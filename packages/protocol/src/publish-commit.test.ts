import { Option, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  isCommitSha,
  isPublishBranch,
  RoomMessageJson,
  RunnerMessageJson,
} from "./index";

const decodeRoom = Schema.decodeUnknownOption(RoomMessageJson);
const decodeRunner = Schema.decodeUnknownOption(RunnerMessageJson);

const ask = {
  _tag: "PublishCommit",
  taskId: "t1",
  requestId: "r1",
  repo: "northwind/clicks",
  sha: "875abf7",
  branch: "pogon/pgn-279-null-byte-fix-prod",
} as const;

describe("publishing a local commit", () => {
  it("decodes the room's ask and the runner's answer", () => {
    expect(decodeRoom(JSON.stringify(ask))).toEqual(Option.some(ask));
    const answer = {
      _tag: "CommitPublished",
      taskId: "t1",
      requestId: "r1",
      branch: ask.branch,
      sha: "875abf79c0de4b1a9e2f3d4c5b6a7980112233aa",
      pushed: true,
    } as const;
    expect(decodeRunner(JSON.stringify(answer))).toEqual(Option.some(answer));
  });

  it("takes any branch name, and refuses a bad name or anything that isn't a sha", () => {
    for (const branch of ["prod", "main", "release/prod-2026-11-18"]) {
      expect(decodeRoom(JSON.stringify({ ...ask, branch }))).toEqual(
        Option.some({ ...ask, branch }),
      );
    }
    for (const branch of ["pogon/../main", "--force", ""]) {
      expect(decodeRoom(JSON.stringify({ ...ask, branch }))).toEqual(
        Option.none(),
      );
    }
    for (const sha of ["HEAD", "main", "875ab", "--all", "875abf7 ", ""]) {
      expect(decodeRoom(JSON.stringify({ ...ask, sha }))).toEqual(
        Option.none(),
      );
    }
    expect(isCommitSha("875ABF7")).toBe(true);
    expect(isPublishBranch("pogon/pgn-279-fix-prod")).toBe(true);
    expect(isPublishBranch("pogon")).toBe(false);
  });
});
