import { uuidv4 } from "@routier/core";
import { MemoryPlugin } from "@routier/memory-plugin";
import { describeQueryProperties } from "@routier/test-utils/queryProperties";

describeQueryProperties("memory", () => new MemoryPlugin(`query-properties-${uuidv4()}`));
