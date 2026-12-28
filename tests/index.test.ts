import { assert } from "chai";
import { DbServiceId, IDbContext, IDbStorageDriver } from "../src";

describe("@aster-js/db", () => {
    it("Should define unique DbServiceId identifiers", () => {
        const id = DbServiceId("ITestDbService");
        assert.isDefined(id);
        assert.isDefined(IDbContext);
        assert.isDefined(IDbStorageDriver);
    });
});
