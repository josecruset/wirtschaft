-- Additive, explicitly reviewed catalog only. Existing data, grants and audit history are preserved.
ALTER TABLE import_job DROP CONSTRAINT import_job_reviewed_family_check;
ALTER TABLE import_job ADD CONSTRAINT import_job_reviewed_family_check CHECK (

 (source_code='ESTAT' AND dataset_code='prc_hicp_minr' AND source_review='eurostat-hicp-2026-10-14') OR
 (source_code='ESTAT' AND dataset_code IN ('une_rt_m','demo_pjan','demo_find')
   AND source_review='eurostat-' || dataset_code || '-2026-10-15' AND NOT publish_requested) OR
 (source_code='BLS' AND dataset_code='LNS14000000' AND source_review='bls-cps-2026-10-15' AND NOT publish_requested) OR (source_review='official-catalog-2026-10-16' AND NOT publish_requested AND
 (source_code,dataset_code) IN (
 ('WB','reviewed:WB:NY.GDP.MKTP.KD'),
 ('WB','reviewed:WB:NY.GDP.MKTP.KD.ZG'),
 ('WB','reviewed:WB:NY.GDP.PCAP.KD'),
 ('WB','reviewed:WB:NE.CON.PRVT.KD'),
 ('WB','reviewed:WB:NE.GDI.FTOT.ZS'),
 ('WB','reviewed:WB:NE.EXP.GNFS.ZS'),
 ('WB','reviewed:WB:NE.IMP.GNFS.ZS'),
 ('WB','reviewed:WB:NV.IND.MANF.ZS'),
 ('WB','reviewed:WB:FP.CPI.TOTL.ZG'),
 ('WB','reviewed:WB:NY.GDP.DEFL.KD.ZG'),
 ('WB','reviewed:WB:SL.UEM.TOTL.ZS'),
 ('WB','reviewed:WB:SL.UEM.1524.ZS'),
 ('WB','reviewed:WB:SL.EMP.TOTL.SP.ZS'),
 ('WB','reviewed:WB:SL.TLF.CACT.ZS'),
 ('WB','reviewed:WB:SL.TLF.TOTL.IN'),
 ('WB','reviewed:WB:SL.GDP.PCAP.EM.KD'),
 ('WB','reviewed:WB:SL.TLF.PART.ZS'),
 ('WB','reviewed:WB:SI.POV.GINI'),
 ('WB','reviewed:WB:SI.DST.10TH.10'),
 ('WB','reviewed:WB:SI.DST.FRST.20'),
 ('WB','reviewed:WB:NY.ADJ.NNTY.PC.KD'),
 ('WB','reviewed:WB:NE.CON.PRVT.PC.KD'),
 ('WB','reviewed:WB:GC.DOD.TOTL.GD.ZS'),
 ('WB','reviewed:WB:GC.XPN.TOTL.GD.ZS'),
 ('WB','reviewed:WB:GC.REV.XGRT.GD.ZS'),
 ('WB','reviewed:WB:GC.TAX.TOTL.GD.ZS'),
 ('WB','reviewed:WB:GC.XPN.INTP.RV.ZS'),
 ('WB','reviewed:WB:FS.AST.PRVT.GD.ZS'),
 ('WB','reviewed:WB:FM.LBL.BMNY.GD.ZS'),
 ('WB','reviewed:WB:FR.INR.LEND'),
 ('WB','reviewed:WB:SP.POP.TOTL'),
 ('WB','reviewed:WB:SP.POP.GROW'),
 ('WB','reviewed:WB:SP.DYN.TFRT.IN'),
 ('WB','reviewed:WB:SP.DYN.CBRT.IN'),
 ('WB','reviewed:WB:SP.DYN.CDRT.IN'),
 ('WB','reviewed:WB:SM.POP.NETM'),
 ('WB','reviewed:WB:SP.POP.65UP.TO.ZS'),
 ('WB','reviewed:WB:SP.URB.TOTL.IN.ZS'),
 ('WB','reviewed:WB:EN.POP.DNST'),
 ('WB','reviewed:WB:SE.TER.ENRR'),
 ('WB','reviewed:WB:SE.XPD.TOTL.GD.ZS'),
 ('WB','reviewed:WB:SH.XPD.CHEX.GD.ZS'),
 ('WB','reviewed:WB:SH.XPD.CHEX.PC.CD'),
 ('WB','reviewed:WB:SP.DYN.LE00.IN'),
 ('WB','reviewed:WB:SP.DYN.IMRT.IN'),
 ('WB','reviewed:WB:SH.MED.BEDS.ZS'),
 ('WB','reviewed:WB:SH.MED.PHYS.ZS'),
 ('WB','reviewed:WB:EG.FEC.RNEW.ZS'),
 ('WB','reviewed:WB:EG.USE.PCAP.KG.OE'),
 ('WB','reviewed:WB:EG.USE.ELEC.KH.PC'),
 ('WB','reviewed:WB:EG.IMP.CONS.ZS'),
 ('WB','reviewed:WB:EG.ELC.RNEW.ZS'),
 ('WB','reviewed:WB:AG.LND.FRST.ZS'),
 ('WB','reviewed:WB:EN.GHG.ALL.PC.CE.AR5'),
 ('ESTAT','reviewed:ESTAT:hpi-level'),
 ('ESTAT','reviewed:ESTAT:housing-cost'),
 ('ESTAT','reviewed:ESTAT:home-ownership'),
 ('ESTAT','reviewed:ESTAT:government-debt'),
 ('ESTAT','reviewed:ESTAT:government-balance'),
 ('ECB','reviewed:ECB:eur-usd'),
 ('ECB','reviewed:ECB:m3')
))
);
ALTER TABLE import_payload DROP CONSTRAINT import_payload_region_code_check;
ALTER TABLE import_payload ADD CONSTRAINT import_payload_region_code_check CHECK(region_code IN ('DE','ES','EU27_2020','EA20','EA21','US','FR','IT','NL','PL','GB','CA','JP','EA_CHANGING'));
CREATE OR REPLACE FUNCTION protect_official_publication() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.external_code IN ('une_rt_m','une_rt_m_nsa','demo_pjan','demo_find','LNS14000000') OR NEW.external_code LIKE 'reviewed:%')
   AND NEW.is_public AND (TG_OP='INSERT' OR NOT OLD.is_public) AND is_import_operator() AND NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) THEN
   RAISE EXCEPTION 'Separate operator publication required' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END;
$$;
