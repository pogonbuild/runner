import { Schema } from "effect";

export const signInProviders = ["github", "google", "apple"] as const;

export const SignInProvider = Schema.Literals(signInProviders);
export type SignInProvider = typeof SignInProvider.Type;

export const isSignInProvider = Schema.is(SignInProvider);

export const lastSignInCookie = "pogon.last_sign_in";

export function lastSignInFrom(cookies: string | null | undefined) {
  for (const part of (cookies ?? "").split(";")) {
    const at = part.indexOf("=");
    if (part.slice(0, at).trim() !== lastSignInCookie) continue;
    const value = part.slice(at + 1).trim();
    return isSignInProvider(value) ? value : null;
  }
  return null;
}

export const signInProviderNames: Record<SignInProvider, string> = {
  github: "GitHub",
  google: "Google",
  apple: "Apple",
};

function listed(value: unknown): ReadonlyArray<unknown> {
  if (!value || typeof value !== "object") return [];
  const providers = (value as { providers?: unknown }).providers;
  return Array.isArray(providers) ? providers : [];
}

export function offeredProviders(value: unknown): SignInProvider[] {
  const named = listed(value);
  return signInProviders.filter(
    (provider) => provider === "github" || named.includes(provider),
  );
}

export function signInFailure(code: string | null | undefined) {
  return code === "account_not_linked"
    ? "That email already has a Pogon account. Sign in the way you signed up."
    : "That sign-in didn't finish. Try again.";
}
