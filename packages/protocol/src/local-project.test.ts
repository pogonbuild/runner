import { describe, expect, it } from "vite-plus/test";
import {
  displayRepo,
  folderSlug,
  isLocalRepo,
  localRepoKey,
  localRepoRunner,
  remotePlace,
  repoLabel,
  runnerTag,
} from "./local-project";

const runnerId = "3F2A9C1E-7b4d-4e2a-9f10-2c3d4e5f6a7b";

describe("local repo keys", () => {
  it("ties a folder to the machine it lives on", () => {
    const key = localRepoKey(runnerId, "Sundial Linear Sync");
    expect(key).toBe("local.3f2a9c1e/Sundial-Linear-Sync");
    expect(isLocalRepo(key)).toBe(true);
    expect(localRepoRunner(key)).toBe(runnerTag(runnerId));
    expect(repoLabel(key)).toBe("Sundial-Linear-Sync");
    expect(displayRepo(key)).toBe("Sundial-Linear-Sync");
  });

  it("never takes a GitHub repo for a folder", () => {
    for (const repo of ["sundial/web", "local/web", "local-3f2a9c1e/web"]) {
      expect(isLocalRepo(repo)).toBe(false);
      expect(localRepoRunner(repo)).toBeNull();
      expect(displayRepo(repo)).toBe(repo);
    }
  });

  it("makes folder names safe for keys", () => {
    expect(folderSlug("Café Notes")).toBe("Cafe-Notes");
    expect(folderSlug(".hidden")).toBe("hidden");
    expect(folderSlug("..")).toBe("folder");
    expect(folderSlug("")).toBe("folder");
  });
});

describe("remote places", () => {
  it("reads the host and repo of any remote, without credentials", () => {
    expect(
      remotePlace("https://pogi:secret@gitlab.com/sundial/api.git"),
    ).toEqual({
      host: "gitlab.com",
      path: "sundial/api",
      name: "api",
      label: "sundial/api",
    });
    expect(remotePlace("git@bitbucket.org:sundial/web.git")).toEqual({
      host: "bitbucket.org",
      path: "sundial/web",
      name: "web",
      label: "sundial/web",
    });
    expect(
      remotePlace("ssh://git@git.sundial.dev:2222/ops/infra/ledger"),
    ).toEqual({
      host: "git.sundial.dev",
      path: "ops/infra/ledger",
      name: "ledger",
      label: "infra/ledger",
    });
    expect(remotePlace("not a remote")).toBeNull();
  });
});
