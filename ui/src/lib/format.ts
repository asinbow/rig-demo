const DAY = 24 * 60 * 60 * 1000;

function startOfDay(date: Date): number {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

export function timeLabel(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(timestamp);
}

export function relativeDay(timestamp: number): string {
  const today = startOfDay(new Date());
  const day = startOfDay(new Date(timestamp));
  const diff = Math.round((today - day) / DAY);
  if (diff <= 0) return timeLabel(timestamp);
  if (diff === 1) return "Yesterday";
  if (diff < 7) return `${diff}d ago`;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
  }).format(timestamp);
}

export function suggestTitle(text: string): string {
  const oneLine = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_`[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const title = oneLine.slice(0, 48).trim();
  return title || "New chat";
}
