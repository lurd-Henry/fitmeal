-- Replace the UUID below with your restaurant's team_id before running.
-- Review the proposed locations first; fresh/live/chilled/smoked items go to the fridge,
-- while other seafood defaults to the freezer.
SELECT special_id, item_name, category,
       CASE
           WHEN item_name ~* '(fresh|live|chilled|smoked|cooked)' THEN 'Fridge'
           ELSE 'Freezer'
       END AS proposed_storage_location
FROM inventory_items
WHERE team_id = 'REPLACE_WITH_YOUR_TEAM_UUID'::uuid
  AND category ILIKE '%seafood%'
ORDER BY item_name;

UPDATE inventory_items
SET storage_location = CASE
        WHEN item_name ~* '(fresh|live|chilled|smoked|cooked)' THEN 'Fridge'
        ELSE 'Freezer'
    END,
    updated_at = NOW()
WHERE team_id = 'REPLACE_WITH_YOUR_TEAM_UUID'::uuid
  AND category ILIKE '%seafood%'
RETURNING special_id, item_name, storage_location;
-- Historical script for databases before migration 009. Storage locations
-- are archived by that migration and are no longer part of the live register.
