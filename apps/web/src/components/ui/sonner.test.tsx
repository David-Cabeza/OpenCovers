import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { Loading } from "@/components/ui/skeleton";
import { ThemeProvider } from "@/lib/theme";
import { useUiStore } from "@/stores/ui-store";

function renderToaster() {
  return render(
    <ThemeProvider>
      <Toaster />
    </ThemeProvider>,
  );
}

describe("Toaster", () => {
  afterEach(() => {
    vi.useRealTimers();
    toast.dismiss();
    useUiStore.setState({ locale: "en" });
  });

  it("labels the notification region in the language of the app", () => {
    useUiStore.setState({ locale: "es" });
    renderToaster();
    expect(screen.getByRole("region", { name: /^Notificaciones/ })).toBeInTheDocument();
  });

  it("keeps an error until it is dismissed and gives it a close button", () => {
    vi.useFakeTimers();
    renderToaster();
    act(() => {
      toast.error("Could not save");
      toast.success("Saved");
    });
    act(() => {
      vi.advanceTimersByTime(30_000);
    });

    expect(screen.getByText("Could not save")).toBeInTheDocument();
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Close" }).length).toBeGreaterThan(0);
  });

  it.each(["Close", "Again"])("folds the messages after a press of %s, so that they do not cover the screen", async (name) => {
    renderToaster();
    act(() => {
      for (const text of ["One", "Two", "Three"]) {
        toast.error(text, { action: { label: "Again", onClick: (event) => event.preventDefault() } });
      }
    });
    const user = userEvent.setup();
    const unfolded = () => document.querySelectorAll("[data-sonner-toast][data-expanded=true]").length;
    await user.hover(await screen.findByText("Three"));
    expect(unfolded()).toBe(3);
    await user.click(screen.getAllByRole("button", { name })[0]);
    expect(unfolded()).toBe(0);
  });
});

describe("Toaster, with messages in two corners", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    act(() => void toast.dismiss());
  });

  it("gives the messages behind the front one the height of their own corner", async () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return { height: this.textContent?.includes("long") ? 180 : 60 } as DOMRect;
    });
    renderToaster();
    act(() => {
      toast.success("One");
      toast.success("Two");
    });
    act(() => void toast.error("A long one", { position: "bottom-left" }));
    await screen.findByText("A long one");
    const corner = (x: string) => document.querySelector<HTMLElement>(`[data-sonner-toaster][data-x-position=${x}]`)!;
    await waitFor(() => expect(corner("right").style.getPropertyValue("--front-toast-height")).toBe("60px"));
    expect(corner("left").style.getPropertyValue("--front-toast-height")).toBe("180px");
  });
});

describe("Loading", () => {
  afterEach(() => useUiStore.setState({ locale: "en" }));

  it("is a busy status region with a text for screen readers", () => {
    render(<Loading>x</Loading>);
    const region = screen.getByRole("status");
    expect(region).toHaveAttribute("aria-busy", "true");
    expect(region).toHaveTextContent("Loading…");
  });
});
