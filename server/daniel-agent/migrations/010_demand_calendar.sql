-- 010: Demand calendar, grand-opening records, expansion log (Dec 24, 2026).
-- Living data: the demand calendar lives in this table so it can be reviewed
-- and refreshed quarterly without code changes. Seed rows for calendar 2027
-- were generated from the rules in server/daniel-agent/demand-calendar.mjs
-- (buildSeason); regenerate or edit rows directly — the engine reads the
-- table, not the code.
CREATE TABLE IF NOT EXISTS daniel_sales.demand_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  segment text NOT NULL,
  name text NOT NULL,
  region text NOT NULL,
  event_start date NOT NULL,
  event_end date NOT NULL,
  wave1_start date NOT NULL,
  wave1_end date NOT NULL,
  wave2_start date NOT NULL,
  wave2_end date NOT NULL,
  angle_wave1 text,
  angle_wave2 text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (segment, name, event_start)
);
CREATE INDEX IF NOT EXISTS demand_events_window_idx ON daniel_sales.demand_events (wave1_start, wave2_end) WHERE active;

-- Grand-opening feed: one dated record per verified opening (business,
-- location, opening date, source). Detection sources: local news / "coming
-- soon" coverage, chamber announcements, business filings and permits,
-- franchise announcements, shopping-center tenant announcements. An opening
-- enters outreach only after the opening is verified real and dated and a
-- contact is found; it then follows the same stop rules, cadence, and
-- deconfliction as every other campaign.
CREATE TABLE IF NOT EXISTS daniel_sales.opening_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_name text NOT NULL,
  location text NOT NULL,
  opening_date date NOT NULL,
  source_type text NOT NULL,
  source_url text,
  region text NOT NULL DEFAULT 'Louisville metro + KY/IN/OH',
  status text NOT NULL DEFAULT 'detected',
  contact_id uuid,
  wave1_start date NOT NULL,
  wave1_end date NOT NULL,
  wave2_start date NOT NULL,
  wave2_end date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS opening_records_date_idx ON daniel_sales.opening_records (opening_date) WHERE status NOT IN ('closed','rejected');

-- Expansion latitude log: every scale / hold / rest decision with the metric
-- that justified it (growth-policy.mjs floors). Surfaces in the dashboard
-- and the weekly scorecard.
CREATE TABLE IF NOT EXISTS daniel_sales.expansion_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  segment text,
  region text,
  campaign text,
  decision text NOT NULL CHECK (decision IN ('scale','hold','rest')),
  metric text NOT NULL,
  metric_value numeric,
  metric_floor numeric,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO daniel_sales.demand_events(segment,name,region,event_start,event_end,wave1_start,wave1_end,wave2_start,wave2_end,angle_wave1,angle_wave2) VALUES
  ('Education','Winter senior night','KY/IN/OH first','2027-02-12','2027-02-12','2027-01-01','2027-01-15','2027-01-29','2027-02-02','Senior night dates are set — photo banners planned early','Senior night is next week — order before the deadline lands'),
  ('Trade Show','Spring trade-show / expo season','National','2027-02-15','2027-02-15','2027-01-04','2027-01-18','2027-02-01','2027-02-05','Booth graphics planned before exhibitor deadlines','Show opens soon — booth banners on a 24-hour turnaround'),
  ('Education','Basketball postseason','KY/IN/OH first','2027-03-01','2027-03-01','2027-01-18','2027-02-01','2027-02-15','2027-02-19','Tournament season signage planned before districts','Tournament week — send-off banners on a deadline'),
  ('Education','Spring sports kickoff (baseball/softball/track)','KY/IN/OH first','2027-03-15','2027-03-15','2027-02-01','2027-02-15','2027-03-01','2027-03-05','Field signage and sponsor banners planned before opening day','Opening day is close — field banners delivered in time'),
  ('Real Estate','Spring real-estate market','Louisville metro + KY/IN/OH','2027-03-15','2027-03-15','2027-02-01','2027-02-15','2027-03-01','2027-03-05','Listing season signage — riders, open-house and sold banners — planned early','Listings are live — open-house banners on a deadline'),
  ('Restaurant/Bar','Patio season opening','Louisville metro + KY/IN/OH','2027-03-20','2027-03-20','2027-02-06','2027-02-20','2027-03-06','2027-03-10','Patio signage and hours banners ready before the first warm weekend','Patio opens soon — banners delivered this week'),
  ('Church','Easter','KY/IN/OH first','2027-03-28','2027-03-28','2027-02-14','2027-02-28','2027-03-14','2027-03-18','Easter is the highest-attendance Sunday of the year — welcome signage planned early','Easter is close — welcome and parking banners still in time'),
  ('Education','Spring senior night','KY/IN/OH first','2027-05-01','2027-05-01','2027-03-20','2027-04-03','2027-04-17','2027-04-21','Senior night and graduation season signage in one plan','Senior night is next week — photo banners on 24-hour production'),
  ('Education','Graduation','KY/IN/OH first','2027-05-20','2027-05-20','2027-04-08','2027-04-22','2027-05-06','2027-05-10','Graduation banners and ceremony signage ordered before the May rush','Graduation is days away — banners still deliverable in time'),
  ('Auto Dealer','Memorial Day tent sale','Louisville metro + KY/IN/OH','2027-05-31','2027-05-31','2027-04-19','2027-05-03','2027-05-17','2027-05-21','Tent-sale lot signage planned before the holiday weekend','Sale weekend is close — lot banners delivered in time'),
  ('Education','Summer gym / facility refresh','KY/IN/OH first','2027-06-15','2027-06-15','2027-05-04','2027-05-18','2027-06-01','2027-06-05','Empty buildings in summer are the cheapest time to re-sign a gym','Crews are scheduled — signage decisions close before school returns'),
  ('Church','Vacation Bible School','KY/IN/OH first','2027-06-15','2027-06-15','2027-05-04','2027-05-18','2027-06-01','2027-06-05','VBS themes and dates are set — banners planned with registration','VBS starts soon — theme banners on a deadline'),
  ('Municipal/Events','July 4th events','Louisville metro + KY/IN/OH','2027-07-04','2027-07-04','2027-05-23','2027-06-06','2027-06-20','2027-06-24','Parade, festival and sponsor signage planned before July','The 4th is days away — event banners on 24-hour production'),
  ('Education','Back-to-school','KY/IN/OH first','2027-08-01','2027-08-01','2027-06-20','2027-07-04','2027-07-18','2027-07-22','New school year signage planned before the rush','Classes start soon — banners delivered before day one'),
  ('Church','Back-to-school outreach','KY/IN/OH first','2027-08-01','2027-08-01','2027-06-20','2027-07-04','2027-07-18','2027-07-22','Backpack and school-supply outreach events planned for August','Outreach event is close — banners delivered before the weekend'),
  ('Municipal/Events','County fair season','Louisville metro + KY/IN/OH','2027-08-01','2027-08-01','2027-06-20','2027-07-04','2027-07-18','2027-07-22','Fair booths, sponsor walls and livestock signage planned early','Fair week is close — booth banners delivered in time'),
  ('Education','Fall sports kickoff (football/soccer/volleyball)','KY/IN/OH first','2027-08-15','2027-08-15','2027-07-04','2027-07-18','2027-08-01','2027-08-05','Fall schedules are set — stadium and gym signage planned early','Season opener is close — sponsor and senior banners on a deadline'),
  ('Municipal/Events','Kentucky State Fair','Louisville metro + KY/IN/OH','2027-08-19','2027-08-19','2027-07-08','2027-07-22','2027-08-05','2027-08-09','State Fair exhibitor signage planned before move-in','Move-in is close — exhibitor banners on a deadline'),
  ('Auto Dealer','Labor Day tent sale','Louisville metro + KY/IN/OH','2027-09-06','2027-09-06','2027-07-26','2027-08-09','2027-08-23','2027-08-27','Labor Day lot signage planned before the holiday weekend','Sale weekend is close — lot banners delivered in time'),
  ('Trade Show','Fall trade-show / expo season','National','2027-09-15','2027-09-15','2027-08-04','2027-08-18','2027-09-01','2027-09-05','Fall show graphics planned before exhibitor deadlines','Show opens soon — booth banners on a 24-hour turnaround'),
  ('Education','Homecoming','KY/IN/OH first','2027-10-01','2027-10-01','2027-08-20','2027-09-03','2027-09-17','2027-09-21','Homecoming week signage planned with the fall calendar','Homecoming is days away — parade and game banners still possible'),
  ('Education','Fall senior night','KY/IN/OH first','2027-10-22','2027-10-22','2027-09-10','2027-09-24','2027-10-08','2027-10-12','Senior night dates are on the calendar — photo banners need lead time','Senior night is next week — 24-hour production saves the date'),
  ('Church','Fall festivals / trunk-or-treat','KY/IN/OH first','2027-10-25','2027-10-25','2027-09-13','2027-09-27','2027-10-11','2027-10-15','Fall festival signage planned while the event is being organized','Festival weekend is close — banners on 24-hour production'),
  ('Education','Fall playoffs / championships','KY/IN/OH first','2027-11-05','2027-11-05','2027-09-24','2027-10-08','2027-10-22','2027-10-26','Playoff runs need send-off and bracket signage','Playoff game this week — send-off banners on a 24-hour turnaround'),
  ('Education','Winter sports kickoff (basketball/wrestling)','KY/IN/OH first','2027-11-20','2027-11-20','2027-10-09','2027-10-23','2027-11-06','2027-11-10','Gym signage refreshed before the first home game','First home game is close — gym banners delivered in time'),
  ('Retail','Black Friday / holiday retail','Louisville metro + KY/IN/OH','2027-11-26','2027-11-26','2027-10-15','2027-10-29','2027-11-12','2027-11-16','Holiday sale signage planned before November','Black Friday is days away — sale banners still deliverable'),
  ('Church','Christmas programs','KY/IN/OH first','2027-12-10','2027-12-10','2027-10-29','2027-11-12','2027-11-26','2027-11-30','Christmas program and candlelight signage planned before December fills up','Program dates are days away — banners still deliverable')
ON CONFLICT (segment,name,event_start) DO NOTHING;
