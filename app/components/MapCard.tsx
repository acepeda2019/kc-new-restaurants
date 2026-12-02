import type { PickCard } from "@/components/AnswerPicks";
import { VisitTimeline } from "@/components/VisitTimeline";

type Props = {
  card: PickCard;
  /** Present for an open place: its name asks the question bar about it. */
  onAsk?: () => void;
};

/**
 * A pin's popup: the same facts and visit timeline as an answer card, from our data. For an
 * open place the name is a button that asks about it ("How is X doing?"), so the map leads
 * into the question bar instead of being a second place to read details.
 */
export function MapCard({ card, onAsk }: Props) {
  return (
    <div className="map-card">
      <h3>
        {onAsk ? (
          <button type="button" className="map-card-ask" onClick={onAsk}>
            {card.place.name}
            <span className="map-card-hint" aria-hidden="true">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"
                strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
              </svg>
              Ask about it
            </span>
            <span className="sr-only">: ask how it is doing</span>
          </button>
        ) : (
          card.place.name
        )}
      </h3>
      <p className="where">{card.where}</p>
      {card.facts.length > 0 && (
        <ul className="facts" aria-label="Facts">
          {card.facts.map((f) => (
            <li key={f.label} className={`fact ${f.tone}`}>{f.label}</li>
          ))}
        </ul>
      )}
      {card.timeline && <VisitTimeline timeline={card.timeline} />}
    </div>
  );
}
