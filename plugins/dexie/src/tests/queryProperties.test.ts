import { uuidv4 } from "@routier/core";
import { describeQueryProperties } from "@routier/test-utils/queryProperties";
import { DexiePlugin } from "../DexiePlugin";

describeQueryProperties("dexie", () => new DexiePlugin(`query-properties-${uuidv4()}`));
