import { PropertyInfo } from '../PropertyInfo';
import { SchemaTypes } from '../types';

export function assertNoObjectIdentity<T extends {}>(properties: PropertyInfo<T>[], collectionName: string): void {
    const objectIdentity = properties.find(property => property.isIdentity === true && property.type === SchemaTypes.Object);

    if (objectIdentity != null) {
        throw new Error(
            `identity() is declared on '${objectIdentity.getAssignmentPath()}', which is an object. ` +
            `An identity must be a string or number property.  Collection Name: ${collectionName}`
        );
    }
}
