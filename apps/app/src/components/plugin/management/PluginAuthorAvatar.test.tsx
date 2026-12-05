// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TLH_PRODUCT_TILE_URL } from "@/lib/tlh-brand";
import { PluginAuthorAvatar } from "./PluginAuthorAvatar";

afterEach(cleanup);

describe("PluginAuthorAvatar", () => {
  it("draws the tlh tile for the official author instead of loading a GitHub avatar", () => {
    const { container } = render(
      <PluginAuthorAvatar
        name="Built in"
        github="get-bb"
        size="detail"
        official
      />,
    );

    expect(screen.getByRole("img", { name: "Built in logo" })).toBeTruthy();
    expect(
      container.querySelector(`img[src="${TLH_PRODUCT_TILE_URL}"]`),
    ).not.toBeNull();
    expect(container.innerHTML).not.toContain("github.com");
  });

  it("keeps loading the GitHub avatar for other authors", () => {
    render(
      <PluginAuthorAvatar name="Ada Lovelace" github="ada" size="detail" />,
    );

    expect(
      screen.getByRole("img", { name: "Ada Lovelace's GitHub avatar" }),
    ).toBeTruthy();
  });
});
