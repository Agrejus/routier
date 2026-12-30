import { s } from '@routier/core/schema';

const owner = s.object({ name: s.string() });

type Owner = typeof owner;
type OwnerFrom = ReturnType<Owner['from']>;

const objectHasNoIdentity: 'identity' extends keyof Owner ? false : true = true;
const stringHasIdentity: 'identity' extends keyof ReturnType<typeof s.string> ? true : false = true;
const numberHasIdentity: 'identity' extends keyof ReturnType<typeof s.number> ? true : false = true;
const objectFromStillTypesIdentity: 'identity' extends keyof OwnerFrom ? true : false = true;

export { objectHasNoIdentity, stringHasIdentity, numberHasIdentity, objectFromStillTypesIdentity };
