import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { OnlineBookingCard } from "./online-booking-card";

const PATH = "/v1/venues/v1/online-booking";
const LOGO_PATH = `${PATH}/logo`;

const LIMITS = {
  uploadAvailable: true,
  unavailableReason: null as string | null,
  maxBytes: 204800,
  minPixels: 64,
  maxPixels: 1024,
  types: ["image/png", "image/jpeg"],
  reportContact: "abuse@example.org" as string | null,
};

const LOGO: { url: string | null; [k: string]: unknown } = {
  url: "https://book.example.org/w/logo/pub1/aaaa.png",
  version: 1,
  contentType: "image/png",
  width: 256,
  height: 128,
  byteSize: 13000,
  sha256: "a".repeat(64),
  source: "upload",
};

const SETTINGS = {
  enabled: false,
  bookingKey: null,
  allowedOrigins: [],
  services: null,
  weekdays: null,
  minPartySize: 1,
  maxPartySize: 8,
  leadTimeMinutes: 0,
  maxAdvanceDays: null,
  selfServiceCutoffMinutes: 120,
  maxOpenBookingsPerContact: 2,
  confirmationMode: "auto",
  askConsent: false,
  locale: "es",
  privacyNoticeUrl: null,
  publicZones: [],
  showServiceNames: false,
  waitlistEnabled: false,
  theme: {},
};

function setup({
  logo = null as typeof LOGO | null,
  limits = LIMITS,
  role = "admin",
  extra = {} as Parameters<typeof mockApi>[0],
} = {}) {
  return mockApi({
    [`GET ${PATH}`]: { body: { ...SETTINGS, logo, logoUpload: limits } },
    "GET /v1/venues": { body: { venues: [{ id: "v1", name: "Venue", timezone: "Europe/Madrid", enabled: true, role }] } },
    [`PUT ${LOGO_PATH}`]: { body: { logo: { ...LOGO, version: 2, url: "https://book.example.org/w/logo/pub1/bbbb.png" } } },
    [`DELETE ${LOGO_PATH}`]: { body: { logo: null, version: 3 } },
    ...extra,
  });
}

/** The section of the card, once the settings and the role have loaded. */
async function section() {
  const heading = await screen.findByRole("heading", { name: "Uploaded logo" });
  return heading.closest("section") as HTMLElement;
}

function png(bytes: number, type = "image/png") {
  return new File([new Uint8Array(bytes)], "logo.png", { type });
}

/** What the browser decodes the next file as. */
function decodesAs(width: number, height: number) {
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width, height, close() {} })));
}

describe("Venue logo", () => {
  afterEach(resetApiMocks);

  it("shows the uploaded logo with its size, and says where it is used", async () => {
    setup({ logo: LOGO });
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    const box = await section();

    expect(within(box).getByRole("img", { name: "The venue's uploaded logo" })).toHaveAttribute("src", LOGO.url);
    expect(within(box).getByText("256 × 128 px, 13 KB")).toBeInTheDocument();
    expect(within(box).getByText(/booking widget and in guest emails, in place of the logo address/)).toBeInTheDocument();
    expect(await within(box).findByRole("button", { name: "Replace logo" })).toBeEnabled();
    expect(within(box).getByText("Anyone can report an uploaded logo to abuse@example.org.")).toBeInTheDocument();
  });

  it("keeps the box and the size when the image cannot load here", async () => {
    setup({ logo: LOGO });
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    const box = await section();

    fireEvent.error(within(box).getByRole("img", { name: "The venue's uploaded logo" }));
    expect(within(box).getByText("The preview cannot be shown here.")).toBeInTheDocument();
    expect(within(box).getByText("256 × 128 px, 13 KB")).toBeInTheDocument();
  });

  it("uploads a file that passes the checks, as its own bytes, and shows the stored logo", async () => {
    const user = userEvent.setup();
    const api = setup();
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    const box = await section();
    expect(within(box).getByText("No logo uploaded")).toBeInTheDocument();
    expect(await within(box).findByRole("button", { name: "Upload logo" })).toBeEnabled();

    decodesAs(200, 100);
    const file = png(5000);
    await user.upload(within(box).getByTestId("logo-file"), file);

    await waitFor(() => expect(within(box).getByText("Logo uploaded.")).toBeInTheDocument());
    const [put] = api.calls("PUT", LOGO_PATH);
    expect(put.body).toBe(file);
    expect(put.headers["Content-Type"]).toBe("image/png");
    expect(put.headers["Idempotency-Key"]).toBeTruthy();
    expect(within(box).getByRole("img", { name: "The venue's uploaded logo" })).toHaveAttribute(
      "src",
      "https://book.example.org/w/logo/pub1/bbbb.png",
    );
    expect(within(box).getByRole("button", { name: "Replace logo" })).toBeInTheDocument();
  });

  it("keeps unsaved edits of the form when a logo is uploaded", async () => {
    const user = userEvent.setup();
    setup();
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    const box = await section();
    const largest = screen.getByLabelText("Largest party");
    await user.clear(largest);
    await user.type(largest, "6");

    decodesAs(200, 100);
    await user.upload(within(box).getByTestId("logo-file"), png(5000));
    await waitFor(() => expect(within(box).getByText("Logo uploaded.")).toBeInTheDocument());
    expect(screen.getByLabelText("Largest party")).toHaveValue("6");
  });

  it.each([
    ["a file over the size limit", png(204801), [200, 100], "The logo file is too big. Use one under 200 KB."],
    ["a type other than PNG or JPEG", png(5000, "image/gif"), [200, 100], "This file is not a PNG or JPEG logo. Upload a PNG or JPEG."],
    ["an image under 64 pixels on a side", png(5000), [300, 32], "The logo must be between 64 and 1024 pixels on each side."],
    ["an image over 1024 pixels on a side", png(5000), [1025, 400], "The logo must be between 64 and 1024 pixels on each side."],
  ] as const)("refuses %s before sending it", async (_, file, [width, height], message) => {
    const user = userEvent.setup({ applyAccept: false });
    const api = setup();
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    const box = await section();
    await within(box).findByRole("button", { name: "Upload logo" });

    decodesAs(width, height);
    await user.upload(within(box).getByTestId("logo-file"), file);

    expect(await within(box).findByRole("alert")).toHaveTextContent(message);
    expect(api.calls("PUT", LOGO_PATH)).toHaveLength(0);
    expect(within(box).getByRole("button", { name: "Upload logo" })).toBeEnabled();
  });

  it("shows the server's refusal next to the control", async () => {
    const user = userEvent.setup();
    setup({ extra: { [`PUT ${LOGO_PATH}`]: { status: 415, body: { code: "logo_unsupported_type" } } } });
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    const box = await section();
    await within(box).findByRole("button", { name: "Upload logo" });

    decodesAs(200, 100);
    await user.upload(within(box).getByTestId("logo-file"), png(5000));

    expect(await within(box).findByRole("alert")).toHaveTextContent("This file is not a PNG or JPEG logo.");
    expect(within(box).getByText("No logo uploaded")).toBeInTheDocument();
  });

  it("explains the demo, shows its logo, and offers no upload", async () => {
    setup({ logo: LOGO, limits: { ...LIMITS, uploadAvailable: false, unavailableReason: "demo", reportContact: null } });
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    const box = await section();

    expect(await within(box).findByText("The demo does not take logo uploads. It shows the logo of its template.")).toBeInTheDocument();
    expect(within(box).getByRole("img", { name: "The venue's uploaded logo" })).toBeInTheDocument();
    expect(within(box).queryByRole("button", { name: /Upload logo|Replace logo/ })).not.toBeInTheDocument();
    expect(within(box).queryByTestId("logo-file")).not.toBeInTheDocument();
  });

  it("points an older demo without a logo to the reset", async () => {
    setup({ logo: null, limits: { ...LIMITS, uploadAvailable: false, unavailableReason: "demo", reportContact: null } });
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    const box = await section();

    expect(
      await within(box).findByText("The demo does not take logo uploads. Use Reset my demo to see the sample logo."),
    ).toBeInTheDocument();
    expect(within(box).queryByText(/It shows the logo of its template/)).not.toBeInTheDocument();
  });

  it("keeps the demo's logo: no remove button there", async () => {
    setup({ logo: LOGO, limits: { ...LIMITS, uploadAvailable: false, unavailableReason: "demo", reportContact: null } });
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    const box = await section();

    expect(await within(box).findByRole("img", { name: "The venue's uploaded logo" })).toBeInTheDocument();
    expect(within(box).queryByRole("button", { name: "Remove logo" })).not.toBeInTheDocument();
  });

  it("draws the uploaded logo in the page preview", async () => {
    setup({ logo: LOGO });
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    await section();

    const preview = screen.getAllByRole("img", { name: "Preview of the booking page" })[0]!;
    const image = preview.querySelector("img");
    expect(image).toHaveAttribute("src", LOGO.url);
    expect(within(preview).queryByText("Logo")).not.toBeInTheDocument();
  });

  it("falls back to the placeholder in the preview when the logo has no address", async () => {
    setup({ logo: { ...LOGO, url: null } });
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    await section();

    const preview = screen.getAllByRole("img", { name: "Preview of the booking page" })[0]!;
    expect(preview.querySelector("img")).toBeNull();
    expect(within(preview).getByText("Logo")).toBeInTheDocument();
  });

  it("names what the server operator must set when the instance takes no upload", async () => {
    setup({ limits: { ...LIMITS, uploadAvailable: false, unavailableReason: "no_report_contact", reportContact: null } });
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    const box = await section();

    expect(await within(box).findByText(/no contact for content reports.*LOGO_TAKEDOWN_CONTACT/)).toBeInTheDocument();
    expect(within(box).queryByRole("button", { name: "Upload logo" })).not.toBeInTheDocument();
  });

  it("shows a member who is not an admin the logo and no control", async () => {
    setup({ logo: LOGO, role: "write" });
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    const box = await section();

    expect(await within(box).findByText("Only an admin can change the logo.")).toBeInTheDocument();
    expect(within(box).getByRole("img", { name: "The venue's uploaded logo" })).toBeInTheDocument();
    expect(within(box).queryByRole("button")).not.toBeInTheDocument();
  });

  it("removes the logo only after confirmation", async () => {
    const user = userEvent.setup();
    const api = setup({ logo: LOGO });
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    const box = await section();

    await user.click(await within(box).findByRole("button", { name: "Remove logo" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Remove the logo?");
    expect(api.calls("DELETE", LOGO_PATH)).toHaveLength(0);

    await user.click(within(dialog).getByRole("button", { name: "Remove logo" }));
    await waitFor(() => expect(within(box).getByText("Logo removed.")).toBeInTheDocument());
    const [del] = api.calls("DELETE", LOGO_PATH);
    expect(del.headers["Idempotency-Key"]).toBeTruthy();
    expect(within(box).getByText("No logo uploaded")).toBeInTheDocument();
    expect(within(box).queryByRole("button", { name: "Remove logo" })).not.toBeInTheDocument();
  });

  it("still lets an admin remove a logo while uploads are off", async () => {
    setup({ logo: LOGO, limits: { ...LIMITS, uploadAvailable: false, unavailableReason: "no_widget_host" } });
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    const box = await section();

    expect(await within(box).findByRole("button", { name: "Remove logo" })).toBeEnabled();
    expect(within(box).getByText(/no booking widget address.*WIDGET_ADDRESS/)).toBeInTheDocument();
  });
});
