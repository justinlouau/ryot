import { feedbackReasons } from "@ryot-io/product-facts/feedback";
import { Effect } from "effect";
import { Form, Link } from "react-router";
import { $path } from "safe-routes";

import { listFeedback, reviewFeedback } from "~/features/feedback.server";
import { requireAdmin } from "~/features/support/admin-session.server";
import { FormattedDate } from "~/features/support/TicketMeta";
import { getDb } from "~/server/config.server";
import { fromPromise } from "~/server/effect.server";
import { runPromise } from "~/server/runtime.server";

import type { Route } from "./+types/admin.feedback";

export const headers = () => ({ "Cache-Control": "private, no-store" });
export const meta = () => [
	{ title: "Docs feedback | Ryot admin" },
	{ name: "robots", content: "noindex" },
];
export const loader = ({ request }: Route.LoaderArgs) =>
	runPromise(
		requireAdmin(request, $path("/admin/feedback")).pipe(
			Effect.andThen(listFeedback(getDb(), new URL(request.url).searchParams)),
		),
	);
export const action = ({ request }: Route.ActionArgs) =>
	runPromise(
		Effect.gen(function* () {
			yield* requireAdmin(request, $path("/admin/feedback"));
			return yield* reviewFeedback(getDb(), yield* fromPromise(() => request.formData()));
		}),
	);

const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });
export default function Feedback({ loaderData }: Route.ComponentProps) {
	const { pending, summaries, selectedPage, selectedReason } = loaderData;
	return (
		<section className="page">
			<div className="wrap report-queue">
				<div className="page-head">
					<Link to={$path("/admin/tickets")}>Support tickets</Link>
					<h1 className="page-title">Docs feedback</h1>
				</div>
				{summaries.length ? (
					<div className="scroll">
						<table className="feedback-table">
							<thead>
								<tr>
									<th>Page</th>
									<th>Yes</th>
									<th>No</th>
									<th>Helpful</th>
								</tr>
							</thead>
							<tbody>
								{summaries.map(({ page, total, negative }) => (
									<tr key={page}>
										<td>
											<Link to={{ search: new URLSearchParams({ page }).toString() }}>{page}</Link>
										</td>
										<td>{total - negative}</td>
										<td>{negative}</td>
										<td>{percent.format(1 - negative / total)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				) : (
					<p>No feedback yet.</p>
				)}
				<h2>Needs review</h2>
				<Form
					className="toolbar feedback-filters"
					key={JSON.stringify([selectedPage, selectedReason])}
				>
					<label>
						Page
						<select name="page" defaultValue={selectedPage}>
							<option value="">All pages</option>
							{summaries.map(({ page }) => (
								<option key={page}>{page}</option>
							))}
						</select>
					</label>
					<label>
						Reason
						<select name="reason" defaultValue={selectedReason}>
							<option value="">All reasons</option>
							{Object.entries(feedbackReasons).map(([key, value]) => (
								<option key={key} value={key}>
									{value}
								</option>
							))}
						</select>
					</label>
					<button className="btn btn-secondary">Filter</button>
				</Form>
				<div className="thread">
					{pending.length === 0 ? <p>No feedback awaiting review.</p> : null}
					{pending.map((row) => (
						<article key={row.id} className="msg">
							<header>
								<b>{row.reason ? feedbackReasons[row.reason] : "Not helpful"}</b>
								<FormattedDate value={row.createdAt} />
							</header>
							<p>{row.page}</p>
							{row.comment ? <p>{row.comment}</p> : null}
							<Form method="post" className="report-actions">
								<button name="id" value={row.id} className="btn btn-secondary">
									Mark reviewed
								</button>
							</Form>
						</article>
					))}
				</div>
			</div>
		</section>
	);
}
