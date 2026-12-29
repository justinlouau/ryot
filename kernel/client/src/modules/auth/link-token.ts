export const linkTokenSearch = (search: Readonly<Record<string, unknown>>) => ({
	token:
		typeof search["token"] === "string" && search["token"] !== "" ? search["token"] : undefined,
});
