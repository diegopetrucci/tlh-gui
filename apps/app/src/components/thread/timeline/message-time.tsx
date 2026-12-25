import {
  formatClockTime,
  formatFullDateTime,
  formatMonthDay,
  formatMonthDayYear,
} from "@/lib/local-date-time";

function formatMessageDay(date: Date, now: Date): string | null {
  if (date.toDateString() === now.toDateString()) {
    return null;
  }
  return date.getFullYear() === now.getFullYear()
    ? formatMonthDay(date)
    : formatMonthDayYear(date);
}

export function formatShortMessageTime(timestamp: number, now: Date): string {
  const date = new Date(timestamp);
  const time = formatClockTime(date);
  const day = formatMessageDay(date, now);
  return day === null ? time : `${day}, ${time}`;
}

export function formatDayMessageTime(timestamp: number, now: Date): string {
  const date = new Date(timestamp);
  const day = formatMessageDay(date, now) ?? "Today";
  return `${day}, ${formatClockTime(date)}`;
}

export function MessageTime({
  timestamp,
  label,
  className,
}: {
  timestamp: number;
  label: string;
  className?: string;
}) {
  const date = new Date(timestamp);
  return (
    <time
      className={className}
      dateTime={date.toISOString()}
      title={formatFullDateTime(date)}
    >
      {label}
    </time>
  );
}
