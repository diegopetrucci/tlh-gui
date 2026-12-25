function createLocalFormatter(options: Intl.DateTimeFormatOptions) {
  let formatter: Intl.DateTimeFormat | undefined;
  return (date: Date): string => {
    if (Number.isNaN(date.getTime())) return date.toString();
    if (formatter === undefined) {
      formatter = new Intl.DateTimeFormat(undefined, options);
      queueMicrotask(() => {
        formatter = undefined;
      });
    }
    return formatter.format(date);
  };
}

export const formatClockTime = createLocalFormatter({
  hour: "numeric",
  minute: "2-digit",
});

export const formatMonthDay = createLocalFormatter({
  month: "short",
  day: "numeric",
});

export const formatMonthDayYear = createLocalFormatter({
  month: "short",
  day: "numeric",
  year: "numeric",
});

export const formatFullDateTime = createLocalFormatter({
  dateStyle: "full",
  timeStyle: "long",
});
