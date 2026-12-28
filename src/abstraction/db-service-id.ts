import { ServiceIdentifier } from "@aster-js/ioc";

export function DbServiceId<T>(name: string): ServiceIdentifier<T> {
    return ServiceIdentifier<T>({ name, namespace: "@aster-js/db", unique: true });
}
