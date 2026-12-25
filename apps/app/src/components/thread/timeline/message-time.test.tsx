// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  formatDayMessageTime,
  formatShortMessageTime,
  MessageTime,
} from "./message-time";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("builds a single clock and day formatter for a batch of earlier messages", () => {
  const now = new Date(2026, 8, 3);
  const NativeDateTimeFormat = Intl.DateTimeFormat;
  const created = vi
    .spyOn(Intl, "DateTimeFormat")
    .mockImplementation(function (locales, options) {
      return new NativeDateTimeFormat(locales, options);
    });
  for (let hour = 0; hour < 20; hour++) {
    formatShortMessageTime(new Date(2026, 8, 1, hour).getTime(), now);
  }
  expect(created).toHaveBeenCalledTimes(2);
});

it("keeps local clocks, calendar days and full titles current after a time zone change", async () => {
  const now = new Date("2026-01-02T09:00:00Z");
  const dates = [
    new Date("2026-01-02T01:30:00Z"),
    new Date("2026-01-01T10:15:00Z"),
    new Date("2025-12-31T01:45:00Z"),
  ];
  for (const zone of ["UTC", "America/Los_Angeles"]) {
    vi.stubEnv("TZ", zone);
    for (const date of dates) {
      const timestamp = date.getTime();
      const clock = date.toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
      });
      const today = date.toDateString() === now.toDateString();
      const day = today
        ? "Today"
        : date.toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
            ...(date.getFullYear() === now.getFullYear()
              ? {}
              : { year: "numeric" }),
          });
      const label = formatShortMessageTime(timestamp, now);
      expect(label).toBe(today ? clock : `${day}, ${clock}`);
      expect(formatDayMessageTime(timestamp, now)).toBe(`${day}, ${clock}`);
      const { container } = render(
        <MessageTime timestamp={timestamp} label={label} />,
      );
      expect(container.querySelector("time")?.title).toBe(
        date.toLocaleString(undefined, {
          dateStyle: "full",
          timeStyle: "long",
        }),
      );
    }
    await Promise.resolve();
  }
});

it("keeps the native fallback for invalid timestamps", () => {
  const now = new Date();
  const fallback = new Date(NaN).toString();
  expect(formatShortMessageTime(NaN, now)).toBe(`${fallback}, ${fallback}`);
  expect(formatDayMessageTime(NaN, now)).toBe(`${fallback}, ${fallback}`);
});
