// What Resend answered in the test of 2026-12-25 (ADR-0060, "Results of the test against Resend"). A test that makes the
// provider refuse a mail for one of these reasons takes the answer from here. A refused field and a refused key
// carry the same `name`, so only the status and the message tell them apart. The sample address in the message is ours.

const refusal = (statusCode: number, name: string, message?: string) =>
  new Response(JSON.stringify({ statusCode, name, message }), { status: statusCode });

const wrongField = (field: "to" | "from") =>
  refusal(
    422,
    "validation_error",
    `Invalid \`${field}\` field. The email address needs to follow the \`email@example.com\` or \`Name <email@example.com>\` format.`,
  );

export const resendRefuses = {
  /** The address of the recipient is malformed. */
  wrongTo: () => wrongField("to"),
  /** The address of the sender is malformed. */
  wrongFrom: () => wrongField("from"),
  /** The API key is malformed, or well formed and unknown. */
  wrongKey: () => refusal(401, "validation_error", "API key is invalid"),
  /** The idempotency key came before with another body. */
  keyWithOtherBody: () => refusal(409, "invalid_idempotent_request"),
};
