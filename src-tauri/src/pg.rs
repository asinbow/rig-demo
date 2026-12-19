//! A PostgreSQL sidecar owned by the app.
//!
//! Dev mode reuses the PostgreSQL binaries on `PATH` (Homebrew on macOS).
//! A packaged build can place a tree under `<resources>/pg/bin` or point
//! `RIGCHAT_PG_BIN` at one. The cluster lives in the app data dir, listens
//! on 127.0.0.1 and a random port, and uses scram auth with a password file
//! that is readable only by the current user.
//!
//! pgvector is intentionally not required yet: chat storage does not need
//! it. RAG will add its own migration once the extension is bundled.

use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    net::TcpListener,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions},
};

const DB_NAME: &str = "rigchat";
const DB_USER: &str = "rigchat";
const PASSWORD_FILE: &str = "pg-password";
const MAX_PORT_ATTEMPTS: usize = 10;

pub struct PgSidecar {
    bin_dir: PathBuf,
    data_dir: PathBuf,
    log_path: PathBuf,
    state_path: PathBuf,
    port: u16,
    password: String,
    running: bool,
}

impl PgSidecar {
    pub async fn start(
        app_data: &Path,
        app_log: &Path,
        resource_dir: Option<&Path>,
    ) -> Result<(Self, PgPool), Box<dyn std::error::Error>> {
        let bin_dir = find_bin_dir(resource_dir)?;
        let data_dir = app_data.join("pgdata");
        let log_path = app_log.join("postgres.log");

        fs::create_dir_all(app_data)?;
        fs::create_dir_all(app_log)?;

        let password = load_or_create_password(app_data)?;
        let mut sidecar = Self {
            bin_dir,
            data_dir,
            log_path,
            state_path: app_data.join("postgres-state.json"),
            port: 0,
            password,
            running: false,
        };

        if !sidecar.data_dir.join("PG_VERSION").exists() {
            sidecar.initdb()?;
        }
        sidecar.ensure_config()?;
        sidecar.start_server()?;

        // The cluster starts with a `postgres` database; create the app one.
        let admin = PgPoolOptions::new()
            .max_connections(1)
            .acquire_timeout(Duration::from_secs(10))
            .connect_with(sidecar.options("postgres"))
            .await?;

        let exists: Option<(i32,)> = sqlx::query_as("SELECT 1 FROM pg_database WHERE datname = $1")
            .bind(DB_NAME)
            .fetch_optional(&admin)
            .await?;

        if exists.is_none() {
            sqlx::query("CREATE DATABASE \"rigchat\"")
                .execute(&admin)
                .await?;
        }
        admin.close().await;

        let pool = PgPoolOptions::new()
            .max_connections(5)
            .acquire_timeout(Duration::from_secs(10))
            .connect_with(sidecar.options(DB_NAME))
            .await?;

        Ok((sidecar, pool))
    }

    /// Stop the server if this sidecar owns a running one.
    pub fn stop(&mut self) {
        if !self.running {
            return;
        }
        let _ = Command::new(self.bin_dir.join("pg_ctl"))
            .arg("-D")
            .arg(&self.data_dir)
            .arg("-m")
            .arg("fast")
            .arg("-w")
            .arg("-t")
            .arg("15")
            .arg("stop")
            .output();
        self.running = false;
        let _ = fs::remove_file(&self.state_path);
    }

    fn options(&self, database: &str) -> PgConnectOptions {
        PgConnectOptions::new()
            .host("127.0.0.1")
            .port(self.port)
            .username(DB_USER)
            .password(&self.password)
            .database(database)
    }

    fn initdb(&self) -> io::Result<()> {
        let password_file = self
            .data_dir
            .parent()
            .unwrap_or(Path::new("."))
            .join(PASSWORD_FILE);
        let output = Command::new(self.bin_dir.join("initdb"))
            .arg("-D")
            .arg(&self.data_dir)
            .arg("-U")
            .arg(DB_USER)
            .arg("--auth-host=scram-sha-256")
            .arg("--auth-local=reject")
            .arg("--pwfile")
            .arg(&password_file)
            .arg("--encoding=UTF8")
            .arg("--locale=C")
            .output()?;

        if !output.status.success() {
            return Err(io::Error::other(format!(
                "initdb failed: {}",
                String::from_utf8_lossy(&output.stderr)
            )));
        }
        Ok(())
    }

    fn ensure_config(&self) -> io::Result<()> {
        let config = self.data_dir.join("postgresql.conf");
        let contents = fs::read_to_string(&config)?;
        if contents.contains("# Added by RigChat") {
            return Ok(());
        }

        let mut file = OpenOptions::new().append(true).open(&config)?;
        writeln!(
            file,
            "\n# Added by RigChat\n\
             listen_addresses = '127.0.0.1'\n\
             unix_socket_directories = ''\n\
             max_connections = 20\n\
             shared_buffers = 128MB\n"
        )?;
        Ok(())
    }

    fn start_server(&mut self) -> io::Result<()> {
        // A previous app run may have left the cluster up. Stop it first so
        // the port and config are ours.
        if self.server_is_running() {
            let _ = Command::new(self.bin_dir.join("pg_ctl"))
                .arg("-D")
                .arg(&self.data_dir)
                .arg("-m")
                .arg("fast")
                .arg("-w")
                .arg("-t")
                .arg("15")
                .arg("stop")
                .output();
        }

        let mut last_error = String::new();
        for _ in 0..MAX_PORT_ATTEMPTS {
            let port = free_port()?;
            let output = Command::new(self.bin_dir.join("pg_ctl"))
                .arg("-D")
                .arg(&self.data_dir)
                .arg("-l")
                .arg(&self.log_path)
                .arg("-o")
                .arg(format!("-p {port}"))
                .arg("-w")
                .arg("-t")
                .arg("30")
                .arg("start")
                .output()?;

            if output.status.success() {
                self.port = port;
                self.running = true;
                self.write_state()?;
                return Ok(());
            }

            last_error = format!(
                "{}\n{}",
                String::from_utf8_lossy(&output.stderr),
                log_tail(&self.log_path)
            );
            if !last_error.to_lowercase().contains("address already in use") {
                break;
            }
        }

        Err(io::Error::other(format!(
            "failed to start PostgreSQL sidecar on 127.0.0.1: {last_error}"
        )))
    }

    fn server_is_running(&self) -> bool {
        Command::new(self.bin_dir.join("pg_ctl"))
            .arg("-D")
            .arg(&self.data_dir)
            .arg("status")
            .output()
            .map(|output| output.status.success())
            .unwrap_or(false)
    }

    fn write_state(&self) -> io::Result<()> {
        let state = format!(
            "{{\n  \"port\": {},\n  \"dataDir\": \"{}\"\n}}\n",
            self.port,
            self.data_dir.display()
        );
        let mut file = OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .mode(0o600)
            .open(&self.state_path)?;
        file.write_all(state.as_bytes())
    }
}

impl Drop for PgSidecar {
    fn drop(&mut self) {
        self.stop();
    }
}

fn find_bin_dir(resource_dir: Option<&Path>) -> io::Result<PathBuf> {
    let mut candidates = Vec::new();

    if let Ok(dir) = std::env::var("RIGCHAT_PG_BIN") {
        candidates.push(PathBuf::from(dir));
    }
    if let Some(resources) = resource_dir {
        candidates.push(resources.join("pg/bin"));
    }
    if let Ok(output) = Command::new("pg_config").arg("--bindir").output()
        && output.status.success()
    {
        candidates.push(PathBuf::from(
            String::from_utf8_lossy(&output.stdout).trim(),
        ));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin"));
    candidates.push(PathBuf::from("/usr/local/bin"));

    for dir in candidates {
        if dir.join("initdb").exists() && dir.join("pg_ctl").exists() {
            return Ok(dir);
        }
    }

    Err(io::Error::other(
        "PostgreSQL binaries not found. Install PostgreSQL (for example \
         `brew install postgresql@14`) or set RIGCHAT_PG_BIN to its bin directory.",
    ))
}

fn load_or_create_password(app_data: &Path) -> io::Result<String> {
    let path = app_data.join(PASSWORD_FILE);
    if path.exists() {
        return Ok(fs::read_to_string(path)?.trim().to_string());
    }

    let password = random_hex(32)?;
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&path)?;
    file.write_all(password.as_bytes())?;
    file.write_all(b"\n")?;
    Ok(password)
}

fn random_hex(bytes: usize) -> io::Result<String> {
    let mut buffer = vec![0u8; bytes];
    File::open("/dev/urandom")?.read_exact(&mut buffer)?;
    let mut output = String::with_capacity(bytes * 2);
    for byte in buffer {
        output.push_str(&format!("{byte:02x}"));
    }
    Ok(output)
}

fn free_port() -> io::Result<u16> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    Ok(listener.local_addr()?.port())
}

fn log_tail(path: &Path) -> String {
    let Ok(contents) = fs::read_to_string(path) else {
        return String::new();
    };
    contents
        .chars()
        .rev()
        .take(2000)
        .collect::<String>()
        .chars()
        .rev()
        .collect()
}
