import { Skeleton } from "@ryot-io/plugin-ui-sdk";

const SECTION_COUNT = 3;

export function HomeSectionsSkeleton() {
	return (
		<div className="grid min-w-0 gap-8">
			{Array.from({ length: SECTION_COUNT }, (_, index) => (
				<div key={index} className="grid gap-3">
					<Skeleton className="h-6 w-36 rounded-md" />
					<Skeleton className="h-44 rounded-xl" />
				</div>
			))}
		</div>
	);
}
