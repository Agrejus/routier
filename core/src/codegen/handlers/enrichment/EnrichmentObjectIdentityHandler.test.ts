import { expect, it } from "@jest/globals";
import { s } from "../../../schema";

it.failing("compiles a schema whose object property is marked as an identity", () => {
    const define = s.define("objectIdentity", { id: s.string().key(), owner: s.object({ name: s.string() }).identity() });

    expect(() => define.compile()).not.toThrow();
});
