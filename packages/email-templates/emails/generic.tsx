import { Text } from "react-email";

import Layout, { type LayoutProps } from "../layout";
import { Lines } from "../lines";

/** Every text prop is already rendered in the recipient's locale, whose tag and direction are `lang` and `dir`. */
type GenericEmailProps = Pick<LayoutProps, "dir" | "lang"> & {
	heading: string;
	message: string;
	preview: string;
};

const GenericEmail = (
	props: GenericEmailProps = { lang: "en", dir: "ltr", heading: "", message: "", preview: "" },
) => (
	<Layout dir={props.dir} lang={props.lang} headingText={props.heading} previewText={props.preview}>
		{props.message === "" ? null : (
			<Text>
				<Lines text={props.message} />
			</Text>
		)}
	</Layout>
);

export default GenericEmail;
