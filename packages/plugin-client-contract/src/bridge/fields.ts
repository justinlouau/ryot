import { strictStruct } from "@ryot-io/contract/schema/utils";
import { Schema } from "effect";

export const bridgeFields = <Type extends string>(type: Type) => ({
	requestId: Schema.String,
	type: Schema.Literal(type),
});

export const bridgeRequest = <Type extends string>(type: Type) => {
	const envelope = bridgeFields(type);
	return <Fields extends Schema.Struct.Fields>(fields: Fields) =>
		strictStruct({ ...fields, ...envelope });
};
