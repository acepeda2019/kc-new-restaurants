-- Warn when an inspection carries a violation code the themes seed doesn't know yet: its
-- violations reach the app with no theme until someone adds it to seeds/violation_themes.csv.
{{ config(severity='warn') }}
select distinct violation_code, violation_description
from {{ ref('stg_kc__inspection_violations') }}
where violation_description is not null
  and (
      violation_code is null
      or violation_code not in (select violation_code from {{ ref('violation_themes') }})
  )
