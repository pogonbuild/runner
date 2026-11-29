import { describe, expect, it } from "vite-plus/test";
import {
  isSignInProvider,
  lastSignInFrom,
  offeredProviders,
  signInFailure,
} from "./sign-in";

describe("sign-in providers", () => {
  it("always offers GitHub first", () => {
    expect(offeredProviders({ providers: ["google", "github"] })).toEqual([
      "github",
      "google",
    ]);
    expect(offeredProviders({ providers: [] })).toEqual(["github"]);
    expect(
      offeredProviders({ providers: ["apple", "github", "google"] }),
    ).toEqual(["github", "google", "apple"]);
  });

  it("offers only GitHub when the answer is missing or broken", () => {
    expect(offeredProviders(null)).toEqual(["github"]);
    expect(offeredProviders({ providers: "google" })).toEqual(["github"]);
    expect(offeredProviders("google")).toEqual(["github"]);
  });

  it("ignores providers this build doesn't know", () => {
    expect(offeredProviders({ providers: ["github", "gitlab"] })).toEqual([
      "github",
    ]);
    expect(isSignInProvider("gitlab")).toBe(false);
    expect(isSignInProvider("google")).toBe(true);
  });
});

describe("the last sign-in", () => {
  it("reads the provider from the cookie header", () => {
    expect(lastSignInFrom("a=1; pogon.last_sign_in=apple; b=2")).toBe("apple");
    expect(lastSignInFrom("pogon.last_sign_in=google")).toBe("google");
  });

  it("ignores a missing or unknown value", () => {
    expect(lastSignInFrom("")).toBeNull();
    expect(lastSignInFrom(null)).toBeNull();
    expect(lastSignInFrom("pogon.last_sign_in=email")).toBeNull();
    expect(lastSignInFrom("xpogon.last_sign_in=apple")).toBeNull();
  });
});

describe("sign-in failures", () => {
  it("says how to get in when the email already has an account", () => {
    expect(signInFailure("account_not_linked")).toBe(
      "That email already has a Pogon account. Sign in the way you signed up.",
    );
    expect(signInFailure("access_denied")).toBe(
      "That sign-in didn't finish. Try again.",
    );
    expect(signInFailure(undefined)).toBe(
      "That sign-in didn't finish. Try again.",
    );
  });
});
