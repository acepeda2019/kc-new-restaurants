with candidates as (
    select * from {{ ref('int_candidates') }}
),

decisions as (
    select * from {{ ref('int_classified_candidates') }} where review_status = 'accepted'
),

violations as (
    select * from {{ ref('stg_kc__inspection_violations') }}
),

inspections as (
    select * from {{ ref('stg_kc__inspections') }}
),

themes as (
    select * from {{ ref('violation_themes') }}
),

params as (
    select * from {{ ref('score_params') }}
),

-- Every county visit to each candidate, oldest first, each with its violations (red first)
-- and their plain theme, so answers can tell how a place has done across visits.
visit_violations as (
    select
        violations.inspection_serial_num,
        list(
            {'type': violations.violation_type, 'points': violations.violation_points,
             'theme': themes.theme, 'description': violations.violation_description}
            order by violations.violation_type desc, violations.violation_points desc,
                     violations.violation_description
        ) as violations
    from violations
    left join themes using (violation_code)
    where violations.violation_description is not null
    group by violations.inspection_serial_num
),

visit_history as (
    select
        inspections.business_id,
        list(
            {'date': inspections.inspection_date, 'type': inspections.inspection_type,
             'result': inspections.inspection_result, 'score': inspections.inspection_score,
             'red_points': inspections.red_points,
             'violations': coalesce(visit_violations.violations, [])}
            -- Same-day visits by serial: the county numbers them in visit order, all one width
            -- today (PFE-RT-<digits>-<year>), so text order is visit order.
            order by inspections.inspection_date, inspections.inspection_serial_num
        ) as inspection_history
    from inspections
    left join visit_violations using (inspection_serial_num)
    where inspections.business_id in (select business_id from candidates)
    group by inspections.business_id
),

-- Go or wait, from the latest scored visit (educational visits aren't scored): Satisfactory →
-- go; Unsatisfactory with a lower score than the scored visit before → wait_improving;
-- otherwise wait. No scored visit yet → not_scored_yet (set in the final select).
scored_visits as (
    select
        business_id,
        inspection_result,
        inspection_score,
        row_number() over (
            partition by business_id order by inspection_date desc, inspection_serial_num desc
        ) as recency
    from inspections
    where inspection_type <> 'Educational Inspection'
      and inspection_result in ('Satisfactory', 'Unsatisfactory')
),

verdicts as (
    select
        latest.business_id,
        case
            when latest.inspection_result = 'Satisfactory' then 'go'
            when latest.inspection_score < previous.inspection_score then 'wait_improving'
            else 'wait'
        end as visit_verdict
    from scored_visits as latest
    left join scored_visits as previous
        on previous.business_id = latest.business_id and previous.recency = 2
    where latest.recency = 1
),

red_violations as (
    select
        business_id,
        list(
            {'date': inspection_date, 'description': violation_description, 'points': violation_points}
            order by inspection_date desc, violation_points desc
        )[1:5] as red_violations
    from violations
    where violation_type = 'RED'
    group by business_id
),

scored as (
    select
        candidates.*,
        decisions.* exclude (business_id, review_status),
        date_diff('day', candidates.first_inspection_date, candidates.pulled_on) as days_open,
        power(0.5, date_diff('day', candidates.first_inspection_date, candidates.pulled_on)
              / params.half_life_days)                                          as freshness,
        greatest(0, 1 - candidates.first_inspection_red_points / params.safety_floor_points) as safety,
        params.w_freshness,
        params.w_safety
    from candidates
    join decisions using (business_id)
    cross join params
),

final as (
    select
        *,
        round(100 * (w_freshness * freshness + w_safety * safety), 1) as score
    from scored
)

select
    final.business_id                                           as restaurant_id,
    final.business_name                                         as name,
    final.address,
    final.city_normalized                                       as city,
    final.zip5,
    final.latitude,
    final.longitude,
    final.geocode_match_status,
    final.category,
    final.opening_type,
    final.replaces_name,
    final.likely_cuisine,
    final.first_inspection_date,
    final.days_open,
    final.first_inspection_type,
    final.first_inspection_result,
    final.first_inspection_red_points,
    final.first_inspection_score,
    final.latest_inspection_date,
    final.latest_inspection_result,
    final.latest_inspection_score,
    final.latest_red_points,
    coalesce(red_violations.red_violations, [])                 as red_violations,
    visit_history.inspection_history,
    coalesce(verdicts.visit_verdict, 'not_scored_yet')          as visit_verdict,
    round(final.freshness, 3)                                   as freshness,
    round(final.safety, 3)                                      as safety,
    final.score,
    row_number() over (
        order by final.score desc, final.first_inspection_date desc, final.business_id
    )                                                           as rank,
    concat_ws('; ',
        'First inspected ' || strftime(final.first_inspection_date, '%b %-d'),
        case
            when final.first_inspection_type = 'Educational Inspection'
                then 'first visit was educational (not scored)'
            when final.first_inspection_red_points = 0 then 'clean first inspection'
            else final.first_inspection_red_points || ' red points at first inspection'
        end,
        case when final.opening_type = 'new_concept' then 'replaces ' || final.replaces_name end
    )                                                           as why,
    final.source,
    final.confidence,
    final.reason                                                as classification_reason
from final
left join red_violations using (business_id)
left join visit_history using (business_id)
left join verdicts using (business_id)
