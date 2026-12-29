// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import Convert from "ansi-to-html";
import { afterEach, expect, it, vi } from "vitest";
import { TerminalOutputBlock } from "./TerminalOutputBlock";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function terminal(output: string) {
  return (
    <TerminalOutputBlock
      commandLine="git ls-files"
      exitCode={0}
      metadataLines={["test metadata"]}
      output={output}
      streaming
    />
  );
}

it("skips ANSI conversion for large plain output", () => {
  const convert = vi.spyOn(Convert.prototype, "toHtml");
  const files = "packages/db/src/events.ts\n".repeat(10_000);
  const { container } = render(terminal(files));
  expect(
    container.querySelector("[data-detail-scroll-area]")?.textContent,
  ).toBe(files);
  expect(convert).not.toHaveBeenCalled();
});

it("switches between literal text and ANSI styles in the same scroller", () => {
  const plain = '  <img src="x"> &amp;\t\n  second line\n';
  const { container, rerender } = render(terminal(plain));
  const scroller = container.querySelector("[data-detail-scroll-area]");
  expect(scroller?.textContent).toBe(plain);
  expect(scroller?.querySelector("img")).toBeNull();

  rerender(terminal("\x1b[41m<error>\x1b[49mreset\x1b[0m"));
  expect(scroller?.textContent).toBe("<error>reset");
  expect(scroller?.querySelector("error")).toBeNull();
  const spans = scroller?.querySelectorAll("span");
  expect(spans?.[0]?.getAttribute("style")).toContain("var(--ansi-bg-fg-1)");
  expect(spans?.[1]?.getAttribute("style")).toContain("var(--foreground)");

  rerender(terminal(plain));
  expect(container.querySelector("[data-detail-scroll-area]")).toBe(scroller);
  expect(scroller?.textContent).toBe(plain);
  expect(scroller?.querySelector("span, img")).toBeNull();
});

it.each(["", "\x1b[0m", "\b"])(
  "omits empty output for %j but keeps command details",
  (output) => {
    const { container, getByText } = render(terminal(output));
    expect(container.querySelector("[data-detail-scroll]")).toBeNull();
    expect(getByText("git ls-files")).toBeTruthy();
    expect(getByText("test metadata")).toBeTruthy();
    expect(getByText("exit code 0")).toBeTruthy();
  },
);

it.each([
  ["a\rb\r\nc", "a\nb\nc"],
  ["a\0b\bc", "abc"],
  ["café \u0080", "café €"],
  [
    "background-color:var(--background)",
    "background-color:var(--background);color:var(--foreground)",
  ],
])("preserves terminal conversion for %j", (output, expected) => {
  const { container } = render(terminal(output));
  expect(
    container.querySelector("[data-detail-scroll-area]")?.textContent,
  ).toBe(expected);
});
