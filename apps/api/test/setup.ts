import { afterAll, afterEach, expect } from "vitest";
import { blockResend, drainBlockedSends } from "./no-resend";

blockResend();

const failOnSwallowedSend = () =>
  expect(drainBlockedSends(), "requests to the mail provider; stub fetch in this test").toEqual([]);
afterEach(failOnSwallowedSend);
afterAll(failOnSwallowedSend);
