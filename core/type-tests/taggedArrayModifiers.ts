import { s, type InferCreateType, type InferType } from '@routier/core/schema';

type Equal<A, B> = (<G>() => G extends A ? 1 : 2) extends (<G>() => G extends B ? 1 : 2) ? true : false;
type Opt<O, K extends keyof O> = {} extends Pick<O, K> ? true : false;
type ModifiersOf<P> = P extends { modifiers: infer M } ? M : 'not a property';
type ItemOf<P> = P extends { instance: (infer I)[] } ? I : 'not an array';

const keyed = s.string().key().tag('t').array();
const plain = s.string().tag('t').array();
const ownOptional = s.string().key().tag('t').array().optional();

const schema = s.define('tagged_array_modifiers', {
    id: s.string().key(),
    keyed,
    plain,
    ownOptional,
}).modify(x => ({
    derived: x.computed(entity => entity.id).tracked().tag('t').array(),
})).compile();

type T = InferType<typeof schema>;
type C = InferCreateType<typeof schema>;

const keyedArrayHasNoModifiers: Equal<ModifiersOf<typeof keyed>, never> = true;
const plainArrayHasNoModifiers: Equal<ModifiersOf<typeof plain>, never> = true;
const itemKeepsItsModifier: Equal<ModifiersOf<ItemOf<typeof keyed>>, 'key'> = true;
const arrayKeepsItsOwnModifier: Equal<ModifiersOf<typeof ownOptional>, 'optional'> = true;

const keyedIsRequired: Opt<T, 'keyed'> = false;
const keyedIsAStringArray: Equal<T['keyed'], string[]> = true;
const ownOptionalIsOptional: Opt<T, 'ownOptional'> = true;

const derivedIsInTheCreateType: 'derived' extends keyof C ? true : false = true;
const derivedIsRequiredOnCreate: Opt<C, 'derived'> = false;
const keyedIsInTheCreateType: 'keyed' extends keyof C ? true : false = true;

export {
    keyedArrayHasNoModifiers,
    plainArrayHasNoModifiers,
    itemKeepsItsModifier,
    arrayKeepsItsOwnModifier,
    keyedIsRequired,
    keyedIsAStringArray,
    ownOptionalIsOptional,
    derivedIsInTheCreateType,
    derivedIsRequiredOnCreate,
    keyedIsInTheCreateType,
};
