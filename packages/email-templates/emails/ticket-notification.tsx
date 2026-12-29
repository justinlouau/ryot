import { Button, Section, Text } from "react-email";

import Layout from "../layout";
import { Lines } from "../lines";

type TicketNotificationEmailProps = {
	message: string;
	subject: string;
	ticketUrl: string;
	headingText: string;
};

const TicketNotificationEmail = (props: TicketNotificationEmailProps) => (
	<Layout lang="en" dir="ltr" previewText={props.message} headingText={props.headingText}>
		<Text className="font-semibold [word-break:break-word]">{props.subject}</Text>
		<Text className="[word-break:break-word]">
			<Lines text={props.message} />
		</Text>
		<Section className="pt-6">
			<Button
				href={props.ticketUrl}
				className="rounded-md bg-ember px-5 py-3 text-sm font-semibold text-ember-ink"
			>
				Reply on ryot.io
			</Button>
		</Section>
		<Text className="text-xs text-muted">Replies to this email aren't read.</Text>
	</Layout>
);

TicketNotificationEmail.PreviewProps = {
	subject: "Plex import never finishes",
	headingText: "New reply on ticket #42",
	ticketUrl: "https://ryot.io/support/42",
	message: "Could you share the logs?\n\nThey're in Settings, under Server administration.",
} satisfies TicketNotificationEmailProps;

export default TicketNotificationEmail;
