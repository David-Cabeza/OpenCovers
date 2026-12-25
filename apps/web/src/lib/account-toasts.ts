import { toast } from "sonner";
import { create } from "zustand";

// Messages can name a guest, and the sign-in screen is for anyone who picks up the tablet. So they belong to the account
// that is signed in: when it leaves, the ones on screen go at once and an answer that comes later shows nothing.

interface AccountToasts {
  /** Changes when the messages on screen have to go. The Toaster starts again with it, so none fades out in sight. */
  epoch: number;
  /** What to say once they are gone. It names nobody. */
  notices: string[];
}

export const useAccountToasts = create<AccountToasts>(() => ({ epoch: 0, notices: [] }));

let muted = false;
let account: string | null = null;

for (const kind of ["success", "info", "warning", "error", "loading"] as const) {
  const show = toast[kind];
  toast[kind] = (message, data) => (muted ? "" : show(message, data));
}

const clear = (notices: string[]) => {
  toast.dismiss();
  useAccountToasts.setState(({ epoch }) => ({ epoch: epoch + 1, notices }));
};

export function openToasts(userId: string) {
  muted = false;
  if (account && account !== userId) clear([]);
  account = userId;
}

export function closeToasts(notices: string[]) {
  clear(notices);
  muted = true;
}

/** Called by the Toaster once it listens again. */
export function showNotices() {
  const { notices } = useAccountToasts.getState();
  if (notices.length === 0) return;
  const was = muted;
  muted = false;
  for (const notice of notices) toast.error(notice);
  muted = was;
}
