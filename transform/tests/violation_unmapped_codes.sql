-- Warn when a violation reaches the app with no theme: its code (the start of the county's
-- description) isn't in seeds/violation_themes.csv yet, or there is no code to read.
-- Reads the mart only, so it runs after the seed is built: the daily job's first pass
-- (--select +int_candidates) never builds the seed, and a test on staging + the seed broke it.
{{ config(severity='warn') }}
select distinct
    opening.restaurant_id,
    violation.description
from {{ ref('mart_new_openings') }} as opening,
    unnest(opening.inspection_history) as visit_row(visit),
    unnest(visit.violations) as violation_row(violation)
where violation.theme is null
