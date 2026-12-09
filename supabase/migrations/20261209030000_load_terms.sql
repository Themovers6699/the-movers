-- Load/unload jobs get their own Written Proposal terms (owner request 2026-12-08).
-- Run after 20261209020000_pos_match.sql. Safe to run again; keeps all data.
--  * company_settings.load_terms: the *** terms for "Load only" and "Unload only" jobs (estimates, Reserve My Spot and
--    Written Proposals). Starts as a copy of the regular terms, which keeps the LOADING a TRUCK/POD line.
--  * The LOADING a TRUCK/POD line is then removed from the regular terms (full moves, pack only, same complex).
--  * save_load_terms(): the office edits them under Settings, like save_proposal_terms(). Both now also trim blank
--    lines at the start and end (they used to keep a trailing empty line).
BEGIN;

ALTER TABLE public.company_settings ADD COLUMN IF NOT EXISTS load_terms text NOT NULL DEFAULT '';

UPDATE public.company_settings SET load_terms=proposal_terms WHERE load_terms='' AND proposal_terms<>'';
UPDATE public.company_settings
 SET proposal_terms=regexp_replace(proposal_terms,E'(^|\\n)[^\\n]*\\*\\*LOADING\\*\\* a \\*\\*TRUCK/POD\\*\\*[^\\n]*','','')
 WHERE proposal_terms LIKE '%**LOADING** a **TRUCK/POD**%' AND load_terms LIKE '%**LOADING** a **TRUCK/POD**%';

CREATE OR REPLACE FUNCTION public.save_load_terms(target_company uuid, terms text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 terms:=btrim(replace(coalesce(terms,''),E'\r',''),E' \n\t');
 IF terms='' THEN RAISE EXCEPTION 'The terms cannot be empty'; END IF;
 IF length(terms)>20000 THEN RAISE EXCEPTION 'The terms are too long (20,000 characters at most)'; END IF;
 UPDATE public.company_settings SET load_terms=terms WHERE company_id=target_company;
END;
$$;
REVOKE ALL ON FUNCTION public.save_load_terms(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_load_terms(uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.save_proposal_terms(target_company uuid, terms text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 terms:=btrim(replace(coalesce(terms,''),E'\r',''),E' \n\t');
 IF terms='' THEN RAISE EXCEPTION 'The terms cannot be empty'; END IF;
 IF length(terms)>20000 THEN RAISE EXCEPTION 'The terms are too long (20,000 characters at most)'; END IF;
 UPDATE public.company_settings SET proposal_terms=terms WHERE company_id=target_company;
END;
$$;
REVOKE ALL ON FUNCTION public.save_proposal_terms(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_proposal_terms(uuid,text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
