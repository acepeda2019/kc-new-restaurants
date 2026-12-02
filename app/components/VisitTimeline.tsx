import type { timelineDots } from "@/lib/format";

type Props = { timeline: NonNullable<ReturnType<typeof timelineDots>> };

/**
 * A place's county visits as dots on a line, oldest first: the date above each dot, the points
 * below (lower is better). Lime passed, orange failed, hollow not scored. Display only; the
 * dots come from `timelineDots`.
 */
export function VisitTimeline({ timeline }: Props) {
  return (
    <div className="timeline">
      {timeline.earlier > 0 && <span className="timeline-earlier">+{timeline.earlier} earlier</span>}
      <ol aria-label="Inspection visits, oldest first">
        {timeline.dots.map((d, i) => (
          <li key={i} className={d.tone}>
            <span className="timeline-date" aria-hidden="true">{d.date}</span>
            <span className="timeline-dot" aria-hidden="true" />
            <span className="timeline-points" aria-hidden="true">{d.points}</span>
            <span className="sr-only">{d.label}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
