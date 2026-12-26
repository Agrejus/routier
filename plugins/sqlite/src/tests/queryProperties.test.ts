import { uuidv4 } from "@routier/core";
import { describeQueryProperties } from "@routier/test-utils/queryProperties";
import { SqliteDbPlugin } from "../index";

describeQueryProperties("sqlite", () => new SqliteDbPlugin(`query-properties-${uuidv4()}.sqlite`));
