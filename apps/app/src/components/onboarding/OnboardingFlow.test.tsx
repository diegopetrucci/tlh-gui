// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { BbRequestTimeoutError } from "@bb/sdk/browser";
import {
  MemoryRouter,
  useNavigate,
  type NavigateFunction,
} from "react-router-dom";
import { StrictMode, useLayoutEffect } from "react";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { toast } from "sonner";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AppToasterView } from "@/components/AppToasterView";
import { appToast } from "@/components/ui/app-toast";
import { APP_OVERLAY_LAYER } from "@/components/ui/app-overlay-layers";
import { hostsQueryOptions } from "@/hooks/queries/host-queries";
import { QuickCreateProjectProvider } from "@/hooks/useQuickCreateProject";
import {
  hostProviderStateQueryKey,
  pluginCatalogSearchQueryKey,
  systemProviderCatalogQueryKey,
  systemProviderStatesQueryKey,
} from "@/hooks/queries/query-keys";
import type {
  SystemProviderCatalogEntry,
  SystemProviderState,
} from "@bb/server-contract";
import type { OnboardingStepId } from "./onboarding-model";
import { recordTelemetryEvent } from "./onboarding-telemetry";
import { OnboardingFlow } from "./OnboardingFlow";

const sdkCalls = vi.hoisted(() => [] as string[]);
const providerStateAnswers = vi.hoisted(
  () => new Map<string, () => Promise<unknown>>(),
);
const providerStateCalls = vi.hoisted(() => [] as (string | undefined)[]);

vi.mock("@/lib/sdk", () => ({
  sdk: new Proxy(
    {},
    {
      get: (_sdk, area) =>
        new Proxy(
          {},
          {
            get: (_area, method) => (args?: { providerId?: string }) => {
              const call = `${String(area)}.${String(method)}`;
              sdkCalls.push(call);
              if (call === "system.providerStates") {
                providerStateCalls.push(args?.providerId);
                const answer = providerStateAnswers.get(args?.providerId ?? "");
                if (answer !== undefined) return answer();
              }
              return new Promise<never>(() => {});
            },
          },
        ),
    },
  ),
}));
vi.mock("@/hooks/useRealtimeSubscription", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.keys(actual).map((name) => [name, () => undefined]),
  );
});
vi.mock("./onboarding-telemetry", () => ({ recordTelemetryEvent: vi.fn() }));

const router: { navigate: NavigateFunction | null } = { navigate: null };

function NavigateProbe() {
  const navigate = useNavigate();
  useLayoutEffect(() => {
    router.navigate = navigate;
  });
  return null;
}

function finishedOutcomes(): unknown[] {
  return vi
    .mocked(recordTelemetryEvent)
    .mock.calls.flatMap(([event]) =>
      event.name === "onboarding_finished" ? [event.properties.outcome] : [],
    );
}

function agentLoadFailures(): unknown[] {
  return vi
    .mocked(recordTelemetryEvent)
    .mock.calls.flatMap(([event]) =>
      event.name === "onboarding_operation" &&
      event.properties.step === "agent" &&
      event.properties.operation === "load"
        ? [event.properties.failure_reason]
        : [],
    );
}

function catalogEntry(id: string): SystemProviderCatalogEntry {
  return {
    id,
    displayName:
      id === "claude-code" ? "Claude Code" : id === "tlh" ? "TLH" : "Codex",
    pluginId: `provider-${id}`,
    pluginName: id,
    pluginEnabled: true,
    enabled: true,
    available: true,
    logoUrl: null,
    info: null,
  };
}

function providerState(
  providerId: string,
  overrides: Partial<SystemProviderState> = {},
): SystemProviderState {
  return {
    providerId,
    displayName: providerId === "claude-code" ? "Claude Code" : "Codex",
    status: "ready",
    statusMessage: null,
    accountEmail: null,
    planLabel: null,
    installedVersion: "2.1.0",
    minimumSupportedVersion: null,
    canInstall: true,
    canUpdate: true,
    loginCommand: "claude auth login",
    localLoginCommand: null,
    internal_DO_NOT_USE_guidedSignIn: false,
    internal_DO_NOT_USE_setupGuidePlanLabel: null,
    ...overrides,
  };
}

function agentProviderState(
  providerId: string,
  displayName: string,
  overrides: Partial<SystemProviderState> = {},
): SystemProviderState {
  return { ...providerState(providerId, overrides), displayName };
}

function tlhProviderState(
  overrides: Partial<SystemProviderState> = {},
): SystemProviderState {
  return agentProviderState("tlh", "TLH", overrides);
}

function completedSteps(): unknown[] {
  return vi
    .mocked(recordTelemetryEvent)
    .mock.calls.flatMap(([event]) =>
      event.name === "onboarding_step_completed" ? [event.properties.step] : [],
    );
}

function skippedSteps(): unknown[] {
  return vi
    .mocked(recordTelemetryEvent)
    .mock.calls.flatMap(([event]) =>
      event.name === "onboarding_step_skipped" ? [event.properties.step] : [],
    );
}

function providerStatesKey() {
  return systemProviderStatesQueryKey({
    environmentId: null,
    hostId: "host_1",
  });
}

function renderFlow({
  initialStep,
  onClose = vi.fn(),
  catalog,
  cachedStates,
  hostStatus = "connected",
  strictMode = false,
}: {
  initialStep: OnboardingStepId;
  onClose?: () => void;
  catalog?: string[];
  cachedStates?: SystemProviderState[];
  hostStatus?: "connected" | "disconnected";
  strictMode?: boolean;
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(hostsQueryOptions(false).queryKey, [
    makeHost({ id: "host_1", name: "bee", status: hostStatus }),
  ]);
  if (catalog !== undefined) {
    queryClient.setQueryData(
      systemProviderCatalogQueryKey(),
      catalog.map(catalogEntry),
    );
  }
  if (cachedStates !== undefined) {
    queryClient.setQueryData(providerStatesKey(), {
      providers: cachedStates,
    });
  }
  const flow = (closing: boolean) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <QuickCreateProjectProvider>
          <NavigateProbe />
          <TooltipProvider>
            <OnboardingFlow
              initialStep={initialStep}
              entry="first_run"
              closing={closing}
              onClose={onClose}
            />
          </TooltipProvider>
        </QuickCreateProjectProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const wrap = (closing: boolean) =>
    strictMode ? <StrictMode>{flow(closing)}</StrictMode> : flow(closing);
  const view = render(wrap(false));
  return {
    queryClient,
    setClosing: (closing: boolean) => view.rerender(wrap(closing)),
    unmount: view.unmount,
  };
}

function agentRow(id: string): HTMLElement {
  const row = document.querySelector(`[data-agent-id="${id}"]`);
  if (!(row instanceof HTMLElement)) throw new Error(`No row for ${id}`);
  return row;
}

function button(name: RegExp): HTMLButtonElement {
  const element = screen.getByRole("button", { name });
  if (!(element instanceof HTMLButtonElement)) throw new Error("Not a button");
  return element;
}

type Viewport = "desktop" | "narrow window" | "phone";

function stubViewport(viewport: Viewport): void {
  const spy = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query: string) => ({
      matches:
        (viewport !== "desktop" && query === "(max-width: 767px)") ||
        (viewport === "phone" &&
          query === "(max-width: 640px) and (pointer: coarse)"),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }));
  onTestFinished(() => spy.mockRestore());
}

async function toasterPlacement(): Promise<string> {
  act(() => {
    appToast.success("Plugin installed", {
      duration: Number.POSITIVE_INFINITY,
    });
  });
  return waitFor(() => {
    const toaster = document.querySelector<HTMLElement>(
      "[data-sonner-toaster]",
    );
    if (toaster === null) throw new Error("No toaster");
    if (!toaster.textContent?.includes("Plugin installed")) {
      throw new Error("Toast not rendered in the toaster");
    }
    expect(Number(toaster.style.zIndex)).toBe(APP_OVERLAY_LAYER.toast);
    return `${toaster.dataset.yPosition}-${toaster.dataset.xPosition}`;
  });
}

function providerStateRequests(): number {
  return sdkCalls.filter((call) => call === "system.providerStates").length;
}

afterEach(() => {
  toast.dismiss();
  cleanup();
  vi.clearAllMocks();
  router.navigate = null;
  vi.useRealTimers();
  sdkCalls.length = 0;
  providerStateAnswers.clear();
  providerStateCalls.length = 0;
});

describe("OnboardingFlow", () => {
  it("keeps the guide on its last step when the user navigates while a failing Finish save is pending", () => {
    const onClose = vi.fn();
    const { setClosing } = renderFlow({ initialStep: "devices", onClose });

    fireEvent.click(button(/Start using bb/u));
    fireEvent.click(button(/Start using bb/u));
    expect(onClose).toHaveBeenCalledTimes(1);
    setClosing(true);
    act(() => {
      void router.navigate?.("/threads/thr_1");
    });
    setClosing(false);
    setClosing(false);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(finishedOutcomes()).toEqual(["completed"]);
    button(/Start using bb/u);
    fireEvent.click(button(/Start using bb/u));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(finishedOutcomes()).toEqual(["completed", "completed"]);
  });

  it("still closes the open guide as skipped when the user navigates away", () => {
    const onClose = vi.fn();
    renderFlow({ initialStep: "devices", onClose });

    act(() => {
      void router.navigate?.("/threads/thr_1");
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(finishedOutcomes()).toEqual(["skipped"]);
  });

  it("prefetches the plugin catalog when the guide opens", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<never>(() => {})),
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const { queryClient } = renderFlow({ initialStep: "agent" });

    expect(
      queryClient.getQueryState(pluginCatalogSearchQueryKey("")),
    ).toBeDefined();
  });

  it("offers Retry and Continue when the agent check never answers", () => {
    vi.useFakeTimers();
    renderFlow({ initialStep: "agent" });

    expect(button(/Continue/u).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    act(() => {
      vi.advanceTimersByTime(10_000);
    });

    expect(screen.getByText("Couldn't load agents")).toBeTruthy();
    expect(button(/Continue/u).disabled).toBe(false);
    expect(agentLoadFailures()).toEqual(["timed_out"]);

    const requestsBeforeRetry = providerStateRequests();
    fireEvent.click(button(/^Retry$/u));
    expect(providerStateRequests()).toBe(requestsBeforeRetry + 1);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(button(/Continue/u).disabled).toBe(true);

    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(button(/^Retry$/u)).toBeTruthy();
    expect(button(/Continue/u).disabled).toBe(false);
    expect(agentLoadFailures()).toEqual(["timed_out"]);
  });

  it("keeps showing agents whose checks answered while slower checks are still running", () => {
    vi.useFakeTimers();
    const { queryClient } = renderFlow({ initialStep: "agent" });
    const catalogEntry = (id: string): SystemProviderCatalogEntry => ({
      id,
      displayName: id,
      pluginId: `provider-${id}`,
      pluginName: id,
      pluginEnabled: true,
      enabled: true,
      available: true,
      logoUrl: null,
      info: null,
    });
    const claudeCode: SystemProviderState = {
      providerId: "claude-code",
      displayName: "Claude Code",
      status: "ready",
      statusMessage: null,
      accountEmail: null,
      planLabel: null,
      installedVersion: "2.1.0",
      minimumSupportedVersion: null,
      canInstall: true,
      canUpdate: true,
      loginCommand: "claude auth login",
      localLoginCommand: null,
      internal_DO_NOT_USE_guidedSignIn: false,
      internal_DO_NOT_USE_setupGuidePlanLabel: null,
    };
    act(() => {
      queryClient.setQueryData(
        hostProviderStateQueryKey({
          hostId: "host_1",
          providerId: "claude-code",
        }),
        { providers: [claudeCode] },
      );
      queryClient.setQueryData(systemProviderCatalogQueryKey(), [
        catalogEntry("claude-code"),
        catalogEntry("codex"),
      ]);
    });

    act(() => {
      vi.advanceTimersByTime(10_000);
    });

    expect(screen.getByText("Claude Code")).toBeTruthy();
    expect(screen.queryByText("Couldn't load agents")).toBeNull();
    expect(agentLoadFailures()).toEqual([]);
  });

  it("shows one agent whose check failed as its own row and rechecks only that agent", async () => {
    providerStateAnswers.set("claude-code", () =>
      Promise.resolve({ providers: [providerState("claude-code")] }),
    );
    providerStateAnswers.set("codex", () =>
      Promise.reject(new BbRequestTimeoutError(75_000)),
    );
    renderFlow({ initialStep: "agent", catalog: ["claude-code", "codex"] });

    const codexRow = await waitFor(() => agentRow("codex"));
    expect(within(codexRow).getByText("Didn't respond in time.")).toBeTruthy();
    expect(within(agentRow("claude-code")).getByText("Ready")).toBeTruthy();
    expect(screen.queryByText("Couldn't load agents")).toBeNull();

    const callsBeforeRetry = providerStateCalls.length;
    providerStateAnswers.set("codex", () =>
      Promise.resolve({ providers: [providerState("codex")] }),
    );
    fireEvent.click(within(codexRow).getByRole("button", { name: "Retry" }));

    await waitFor(() =>
      expect(within(agentRow("codex")).getByText("Ready")).toBeTruthy(),
    );
    expect(providerStateCalls.slice(callsBeforeRetry)).toEqual(["codex"]);
  });

  it("lets an agent the cached list could not check be retried on its own", async () => {
    renderFlow({
      initialStep: "agent",
      catalog: ["claude-code", "codex"],
      cachedStates: [
        providerState("claude-code"),
        providerState("codex", {
          status: "unknown",
          statusMessage: "Could not determine the codex version.",
        }),
      ],
    });
    providerStateAnswers.set("codex", () =>
      Promise.resolve({ providers: [providerState("codex")] }),
    );

    const codexRow = await waitFor(() => agentRow("codex"));
    expect(within(codexRow).getByText("Couldn't load agent")).toBeTruthy();
    fireEvent.click(
      within(codexRow).getByRole("button", { name: /Show details/u }),
    );
    expect(
      within(codexRow).getByText("Could not determine the codex version."),
    ).toBeTruthy();
    const retry = within(codexRow).getByRole("button", { name: "Retry" });
    expect((retry as HTMLButtonElement).disabled).toBe(false);

    const callsBeforeRetry = providerStateCalls.length;
    fireEvent.click(retry);

    await waitFor(() =>
      expect(within(agentRow("codex")).getByText("Ready")).toBeTruthy(),
    );
    expect(providerStateCalls.slice(callsBeforeRetry)).toEqual(["codex"]);
  });

  it("lets the list be retried when an offline machine's cached agents all failed", async () => {
    renderFlow({
      initialStep: "agent",
      catalog: ["claude-code", "codex"],
      hostStatus: "disconnected",
      cachedStates: [
        providerState("claude-code", { status: "unknown" }),
        providerState("codex", { status: "unknown" }),
      ],
    });

    expect(
      await screen.findByText(
        "Can't reach bee. Make sure tlh is running there, then retry.",
      ),
    ).toBeTruthy();
    const retry = button(/^Retry$/u);
    expect(retry.disabled).toBe(false);

    const callsBeforeRetry = providerStateCalls.length;
    fireEvent.click(retry);

    await waitFor(() =>
      expect(providerStateCalls.slice(callsBeforeRetry).sort()).toEqual([
        "claude-code",
        "codex",
      ]),
    );
  });

  it("says an agent couldn't load when its check fails for another reason", async () => {
    providerStateAnswers.set("claude-code", () =>
      Promise.resolve({ providers: [providerState("claude-code")] }),
    );
    providerStateAnswers.set("codex", () => Promise.reject(new Error("boom")));
    renderFlow({ initialStep: "agent", catalog: ["claude-code", "codex"] });

    const codexRow = await waitFor(() => agentRow("codex"));
    expect(within(codexRow).getByText("Couldn't load agent")).toBeTruthy();
    expect(
      within(codexRow).getByRole("button", { name: "Retry" }),
    ).toBeTruthy();
  });

  it("shows one list-wide failure when every check failed, and Retry rechecks just those agents", async () => {
    providerStateAnswers.set("", () => Promise.reject(new Error("boom")));
    providerStateAnswers.set("claude-code", () =>
      Promise.reject(new Error("boom")),
    );
    providerStateAnswers.set("codex", () => Promise.reject(new Error("boom")));
    renderFlow({ initialStep: "agent", catalog: ["claude-code", "codex"] });

    expect(await screen.findByText("Couldn't load agents")).toBeTruthy();
    expect(screen.queryByText("Couldn't load agent")).toBeNull();

    const callsBeforeRetry = providerStateCalls.length;
    fireEvent.click(button(/^Retry$/u));

    await waitFor(() =>
      expect(providerStateCalls.slice(callsBeforeRetry).sort()).toEqual([
        "claude-code",
        "codex",
      ]),
    );
  });

  it("says the machine can't be reached when every check failed while it is offline", async () => {
    providerStateAnswers.set("", () => Promise.reject(new Error("boom")));
    providerStateAnswers.set("claude-code", () =>
      Promise.reject(new Error("boom")),
    );
    providerStateAnswers.set("codex", () => Promise.reject(new Error("boom")));
    renderFlow({
      initialStep: "agent",
      catalog: ["claude-code", "codex"],
      hostStatus: "disconnected",
    });

    expect(
      await screen.findByText(
        "Can't reach bee. Make sure tlh is running there, then retry.",
      ),
    ).toBeTruthy();
  });

  it("hides tlh-main from the agent step rows and checks, keeping other providers", async () => {
    providerStateAnswers.set("tlh", () =>
      Promise.resolve({
        providers: [tlhProviderState({ status: "not_installed" })],
      }),
    );
    providerStateAnswers.set("codex", () =>
      Promise.resolve({
        providers: [providerState("codex", { status: "not_installed" })],
      }),
    );
    renderFlow({
      initialStep: "agent",
      catalog: ["tlh", "tlh-main", "codex"],
    });

    expect(await waitFor(() => agentRow("tlh"))).toBeTruthy();
    expect(await waitFor(() => agentRow("codex"))).toBeTruthy();
    expect(document.querySelector('[data-agent-id="tlh-main"]')).toBeNull();
    expect(
      providerStateCalls.filter((providerId) => providerId !== undefined),
    ).not.toContain("tlh-main");
  });

  it("hides tlh-main rows from the aggregate provider list", () => {
    renderFlow({
      initialStep: "agent",
      cachedStates: [
        agentProviderState("tlh-main", "TLH Main", { status: "not_installed" }),
        tlhProviderState({ status: "not_installed" }),
      ],
    });

    expect(agentRow("tlh")).toBeTruthy();
    expect(document.querySelector('[data-agent-id="tlh-main"]')).toBeNull();
  });

  it("records Continue as skipped when only hidden tlh-main is ready", () => {
    renderFlow({
      initialStep: "agent",
      cachedStates: [
        agentProviderState("tlh-main", "TLH Main"),
        tlhProviderState({ status: "not_installed" }),
      ],
    });

    fireEvent.click(button(/^Continue$/u));

    expect(screen.getByText("Add your projects")).toBeTruthy();
    expect(skippedSteps()).toEqual(["agent"]);
    expect(completedSteps()).toEqual([]);
  });

  it("continues to Projects when TLH is ready on arrival", () => {
    renderFlow({ initialStep: "agent", cachedStates: [tlhProviderState()] });

    expect(screen.getByText("Add your projects")).toBeTruthy();
    expect(completedSteps()).toEqual(["agent"]);
  });

  it("keeps the agent step after the user goes back from Projects", () => {
    renderFlow({ initialStep: "agent", cachedStates: [tlhProviderState()] });
    expect(screen.getByText("Add your projects")).toBeTruthy();

    fireEvent.click(button(/^Back$/u));

    expect(screen.getByText("Connect a coding agent")).toBeTruthy();
    expect(screen.queryByText("Add your projects")).toBeNull();
    expect(agentRow("tlh")).toBeTruthy();
  });

  it("continues to Projects when TLH's own check is ready before the provider list settles", async () => {
    providerStateAnswers.set("tlh", () =>
      Promise.resolve({ providers: [tlhProviderState()] }),
    );
    renderFlow({ initialStep: "agent", catalog: ["tlh"] });

    expect(await screen.findByText("Add your projects")).toBeTruthy();
    expect(completedSteps()).toEqual(["agent"]);
  });

  it("records the auto-advance once in Strict Mode", () => {
    renderFlow({
      initialStep: "agent",
      cachedStates: [tlhProviderState()],
      strictMode: true,
    });

    expect(screen.getByText("Add your projects")).toBeTruthy();
    expect(completedSteps()).toEqual(["agent"]);
  });

  it("continues to Projects when TLH becomes ready during the first agent visit", async () => {
    const { queryClient } = renderFlow({
      initialStep: "agent",
      cachedStates: [tlhProviderState({ status: "not_installed" })],
    });
    expect(screen.getByText("Connect a coding agent")).toBeTruthy();

    act(() => {
      queryClient.setQueryData(providerStatesKey(), {
        providers: [tlhProviderState()],
      });
    });

    expect(await screen.findByText("Add your projects")).toBeTruthy();
    expect(completedSteps()).toEqual(["agent"]);
  });

  it("does not auto-advance again after leaving the agent step with Continue", async () => {
    const { queryClient } = renderFlow({
      initialStep: "agent",
      cachedStates: [tlhProviderState({ status: "not_installed" })],
    });
    fireEvent.click(button(/^Continue$/u));
    expect(screen.getByText("Add your projects")).toBeTruthy();

    await act(async () => {
      queryClient.setQueryData(providerStatesKey(), {
        providers: [tlhProviderState()],
      });
    });
    expect(screen.getByText("Add your projects")).toBeTruthy();

    fireEvent.click(button(/^Back$/u));

    expect(screen.getByText("Connect a coding agent")).toBeTruthy();
    expect(screen.queryByText("Add your projects")).toBeNull();
    expect(within(agentRow("tlh")).getByText("Ready")).toBeTruthy();
  });

  it.each([
    [
      "TLH is missing and another provider is ready",
      [agentProviderState("codex", "Codex")],
    ],
    ["TLH is not ready", [tlhProviderState({ status: "not_installed" })]],
  ])("keeps the agent step when %s", (_label, states) => {
    renderFlow({ initialStep: "agent", cachedStates: [...states] });

    expect(screen.getByText("Connect a coding agent")).toBeTruthy();
    expect(screen.queryByText("Add your projects")).toBeNull();
    expect(completedSteps()).toEqual([]);
  });

  it.each([
    ["narrow window", "bottom-right"],
    ["phone", "top-center"],
  ] as const)("shows toasts on a %s at %s", async (viewport, placement) => {
    stubViewport(viewport);
    render(<AppToasterView />);
    renderFlow({ initialStep: "plugins" });

    expect(await toasterPlacement()).toBe(placement);
  });

  it("returns toasts to the app's narrow-window placement once the guide closes", async () => {
    stubViewport("narrow window");
    render(<AppToasterView />);
    const { unmount } = renderFlow({ initialStep: "plugins" });
    expect(await toasterPlacement()).toBe("bottom-right");

    unmount();

    expect(await toasterPlacement()).toBe("top-center");
  });
});
