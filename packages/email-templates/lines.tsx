import { createElement, Fragment } from "react";

/** Renders each line break of plain text as `<br>`, which HTML would otherwise collapse. */
export const Lines = ({ text }: { text: string }) =>
	createElement(
		Fragment,
		null,
		...text
			.split("\n")
			.flatMap((line, index) => (index === 0 ? [line] : [createElement("br"), line])),
	);
