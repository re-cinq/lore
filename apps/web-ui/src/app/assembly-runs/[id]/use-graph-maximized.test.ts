// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useGraphMaximized } from "./use-graph-maximized";

const press = (key: string) => () =>
  document.dispatchEvent(new KeyboardEvent("keydown", { key }));

describe("useGraphMaximized", () => {
  it("restores the graph on Escape", () => {
    const { result } = renderHook(() => useGraphMaximized());

    act(() => result.current.toggleGraphMaximized());
    act(press("Escape"));

    expect(result.current.graphMaximized).toBe(false);
  });

  it("keeps the graph maximized on Enter", () => {
    const { result } = renderHook(() => useGraphMaximized());

    act(() => result.current.toggleGraphMaximized());
    act(press("Enter"));

    expect(result.current.graphMaximized).toBe(true);
  });

  it("leaves the graph restored when Escape is pressed before it was maximized", () => {
    const { result } = renderHook(() => useGraphMaximized());

    act(press("Escape"));

    expect({
      graphMaximized: result.current.graphMaximized,
      overflow: document.body.style.overflow,
    }).toEqual({ graphMaximized: false, overflow: "" });
  });

  it("frees the page's scroll when the page leaves while the graph is maximized", () => {
    const { result, unmount } = renderHook(() => useGraphMaximized());

    act(() => result.current.toggleGraphMaximized());
    unmount();

    expect(document.body.style.overflow).toBe("");
  });

  it("locks the page's scroll while maximized and frees it when restored", () => {
    const { result } = renderHook(() => useGraphMaximized());

    act(() => result.current.toggleGraphMaximized());
    const whileMaximized = document.body.style.overflow;

    act(() => result.current.toggleGraphMaximized());

    expect({ whileMaximized, restored: document.body.style.overflow }).toEqual({
      whileMaximized: "hidden",
      restored: "",
    });
  });

  it("gives the page back its own overflow scroll when the graph is restored", () => {
    document.body.style.overflow = "scroll";
    const { result } = renderHook(() => useGraphMaximized());

    act(() => result.current.toggleGraphMaximized());
    act(() => result.current.toggleGraphMaximized());
    const restored = document.body.style.overflow;

    document.body.style.overflow = "";

    expect(restored).toBe("scroll");
  });

  it("gives the page back its own overflow scroll when it leaves with the graph maximized", () => {
    document.body.style.overflow = "scroll";
    const { result, unmount } = renderHook(() => useGraphMaximized());

    act(() => result.current.toggleGraphMaximized());
    unmount();
    const restored = document.body.style.overflow;

    document.body.style.overflow = "";

    expect(restored).toBe("scroll");
  });
});
