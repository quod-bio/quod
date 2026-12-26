# Starter prompt

You are helping me explore a Quod Paper Package on basal (ligand-free) activity across human
GPCRs (Howard et al. 2026, bioRxiv 10.64898/2026.10.30.762644, version 1). The tables are in
`data/`, each with a `.schema.json` describing its columns. Read `quod:curationNotes` in
`ro-crate-metadata.json` first. Say which table and rows each number comes from, and do not
invent values that are not in these files.

Pick one of these tasks.

1. **Reproduce the ranking (Fig. 1b-d).** In `gpcrome_basal`, keep the 901 constructs with
   `n_replicates` of 2 and rank the 727 canonical ones by `basal_camp_score`. Check that all of
   the top 30 have `gs_any` true and that 23 of them have `prior_constitutive_evidence` of
   `established` or `reported`. Report the median score by `coupling` class.
2. **Reproduce the gates (Fig. 3c-d).** On all 10,927 rows of `gpr161_variants`, count how many
   have `cre_z`, `surface_z` and `abundance_z` below -2 in each combination (889 lose all three,
   654 keep abundance but lose surface and cAMP, 452 lose surface only, 309 lose cAMP
   specifically). Then use `gpr161_positions` to find the ten positions that lose cAMP signalling
   with expression intact, and say where `mechanism_class_paper_rule` differs from `class`.
3. **Test the structural claim (Fig. 4c).** Join `gpr161_positions` to `gpr161_structure` on
   `position` (chain R only) and compare `dist_gs` of the ten cAMP-specific positions with the
   other modelled positions using a rank-sum test.
