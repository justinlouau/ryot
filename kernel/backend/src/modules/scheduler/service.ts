import { Clock, Duration, Effect } from "effect";

const DEFAULT_FREQUENT_INTERVAL = Duration.minutes(5);

export const parseFrequentSchedule = (value: string | undefined): null | Duration.Duration => {
	if (!value) {
		return null;
	}

	const normalized = value.trim().toLowerCase();
	if (normalized === "every minute") {
		return Duration.minutes(1);
	}
	if (normalized === "every hour") {
		return Duration.hours(1);
	}

	const match = normalized.match(/^every\s+(\d+)\s+(minute|minutes|hour|hours)$/);
	if (!match) {
		return null;
	}

	const amountText = match[1];
	const unit = match[2];
	if (!amountText || !unit) {
		return null;
	}

	const amount = Number.parseInt(amountText, 10);
	if (!Number.isFinite(amount) || amount <= 0) {
		return null;
	}

	return unit.startsWith("hour") ? Duration.hours(amount) : Duration.minutes(amount);
};

export const frequentCronInterval = (value: string | undefined): Duration.Duration =>
	parseFrequentSchedule(value) ?? DEFAULT_FREQUENT_INTERVAL;

/** One cleanup's share of a tick. The frequent tasks run one after another and must fit between two ticks. */
const DRAIN_BUDGET = Duration.seconds(12);

/** Repeats a bounded batch until it reports nothing left or the cleanup has used its share of the tick. */
export const drainBatches = Effect.fnUntraced(function* <E, R>(
	batch: Effect.Effect<{ readonly more: boolean }, E, R>,
) {
	const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(DRAIN_BUDGET);
	let more = true;
	while (more) {
		more = (yield* batch).more && (yield* Clock.currentTimeMillis) < deadline;
	}
});
