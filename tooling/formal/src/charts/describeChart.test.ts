import { describe, expect, it } from "@jest/globals";
import { describeChart } from "./describeChart";
import { doorChart } from "./fixtures";
import type { EventOf, StateOf } from "./chart";
import type { ChartAdapter } from "./runPath";

class Door {
    position: "shut" | "wide" = "shut";
    bolted = false;
    splintered = false;
}

const expectDoor = (position: Door["position"], bolted: boolean, splintered: boolean) => (door: Door) => {
    expect({ position: door.position, bolted: door.bolted, splintered: door.splintered }).toEqual({ position, bolted, splintered });
};

const doorAdapter = (bolts: boolean): ChartAdapter<StateOf<typeof doorChart>, EventOf<typeof doorChart>, Door> => ({
    start: () => new Door(),
    stop: () => undefined,
    events: {
        OPEN: door => { door.position = "wide"; },
        CLOSE: door => { door.position = "shut"; },
        LOCK: door => { door.bolted = bolts; },
        UNLOCK: door => { door.bolted = false; },
        KICK: door => { door.splintered = true; },
    },
    states: {
        closed: expectDoor("shut", false, false),
        open: expectDoor("wide", false, false),
        locked: expectDoor("shut", true, false),
        broken: expectDoor("shut", true, true),
    },
});

describeChart("a door object", doorChart, doorAdapter(true));

describeChart("a door whose bolt never moves", doorChart, doorAdapter(false), { "closed -LOCK-> locked": "the jammed bolt" });

describe("describeChart", () => {
    it("refuses a known defect that no generated path reaches", () => {
        expect(() => describeChart("a door", doorChart, doorAdapter(true), { "open -KICK-> broken": "#0" }))
            .toThrow("door: known defects name steps no generated path takes: open -KICK-> broken");
    });
});
