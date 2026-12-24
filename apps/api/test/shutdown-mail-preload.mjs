// Loaded by shutdown.test.ts into the API process: the mail provider answers slowly and nothing leaves the machine.
const real = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname !== "api.resend.com") return real(input, init);
  console.log("mail: sending");
  await new Promise((resolve) => setTimeout(resolve, Number(process.env.TEST_MAIL_DELAY_MS)));
  console.log("mail: sent");
  return new Response("{}", { status: 200 });
};
