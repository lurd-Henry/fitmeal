-- Inventory import from Untitled spreadsheet - Sheet1.csv
-- Review the team supervisor email below before running this script in Neon SQL Editor.
-- Source has 135 rows; repeated Marker and Paper Tape rows are preserved with their original categories.
-- Requires the current schema, or existing-database migrations 003 and 004.
-- Source Amount, Stock At Hand, Unit(kg), Total Price are blank/unspecified: imported quantity, par and unit value are 0;
-- unit defaults to 'kg', storage location and description remain NULL. Edit these values afterward in MyStock.

BEGIN;

DO $import$
DECLARE
    v_supervisor_email TEXT := 'henrywrites.b@gmail.com';
    v_team_id UUID;
    v_supervisor_id UUID;
    v_inserted INTEGER;
BEGIN
    SELECT team_id, id INTO v_team_id, v_supervisor_id
    FROM users
    WHERE email = lower(v_supervisor_email)
      AND role = 'inventory_supervisor'
      AND is_active = TRUE
    LIMIT 1;

    IF v_team_id IS NULL OR v_supervisor_id IS NULL THEN
        RAISE EXCEPTION 'No active supervisor found for email %. Replace REPLACE_WITH_SUPERVISOR_EMAIL and retry.', v_supervisor_email;
    END IF;

    WITH source_rows(source_no, item_name, category) AS (
        VALUES
        (1, 'Spoon', 'Cutleries'),
        (2, 'Cup', 'Cutleries'),
        (3, 'Knife', 'Cutleries'),
        (4, 'Plate', 'Cutleries'),
        (5, 'Fork', 'Cutleries'),
        (6, 'Skewer', 'Cutleries'),
        (7, 'Dental Floss', 'Cutleries'),
        (8, 'Serviett', 'Tissues'),
        (9, 'Kitchen Roll', 'Tissues'),
        (10, 'Iron Sponge', 'Sanitation'),
        (11, 'Hair net', 'Sanitation'),
        (12, 'Liquid Soap', 'Sanitation'),
        (13, 'Green Sponge', 'Sanitation'),
        (14, 'Gloves', 'Sanitation'),
        (15, 'Portioning Nylon', 'Packaging Materials'),
        (16, 'Paper Tape', 'Packaging Materials'),
        (17, 'Marker', 'Stationary'),
        (18, 'Sweet Corn', 'Vegetables'),
        (19, 'Okra', 'Vegetables'),
        (20, 'Uziza', 'Vegetables'),
        (21, 'Basil Leaf', 'Vegetables'),
        (22, 'Lime', 'Vegetables'),
        (23, 'Fresh Onion', 'Vegetables'),
        (24, 'Spring Onion', 'Vegetables'),
        (25, 'Efo Shoko', 'Vegetables'),
        (26, 'Yam', 'Farm Produce'),
        (27, 'Beans (Sweet/butter beans)', 'Farm Produce'),
        (28, 'Cherry Tomatoes', 'Vegetables'),
        (29, 'Fresh Tomatoes', 'Vegetables'),
        (30, 'Basmastic Rice', 'Vegetables'),
        (31, 'Yellow Bell Pepper', 'Vegetables'),
        (32, 'Red Bell Pepper', 'Vegetables'),
        (33, 'Fresh Pepper', 'Vegetables'),
        (34, 'Rice', 'Vegetables'),
        (35, 'Bay Leaf', 'Vegetables'),
        (36, 'Elubo (Amala Flour)', 'Vegetables'),
        (37, 'Radish Sprout', 'Vegetables'),
        (38, 'Red beet Sprout', 'Vegetables'),
        (39, 'Irish Potatoes', 'Vegetables'),
        (40, 'Celantro', 'Vegetables'),
        (41, 'Fresh Mushroom', 'Vegetables'),
        (42, 'Sweet Potatoes', 'Vegetables'),
        (43, 'Cucumber', 'Vegetables'),
        (44, 'Brocolli', 'Vegetables'),
        (45, 'Ginger', 'Vegetables'),
        (46, 'Garlic', 'Vegetables'),
        (47, 'Avocado', 'Vegetables'),
        (48, 'Green Pepper', 'Vegetables'),
        (49, 'Green Bell Pepper', 'Vegetables'),
        (50, 'Coriander', 'Vegetables'),
        (51, 'Fresh Thyme', 'Vegetables'),
        (52, 'Carrot', 'Vegetables'),
        (53, 'Red Tatashi', 'Vegetables'),
        (54, 'Beet root', 'Vegetables'),
        (55, 'Plaintain', 'Vegetables'),
        (56, 'Imported Lemon', 'Vegetables'),
        (57, 'Orange', 'Vegetables'),
        (58, 'Shombo', 'Vegetables'),
        (59, 'Iceberg Lettuce', 'Vegetables'),
        (60, 'Celery', 'Vegetables'),
        (61, 'Bok Choy', 'Vegetables'),
        (62, 'Lettuce', 'Vegetables'),
        (63, 'Parsley Leaf', 'Vegetables'),
        (64, 'Green Leaf', 'Vegetables'),
        (65, 'White Pepper', 'Vegetables'),
        (66, 'Red Raddish', 'Vegetables'),
        (67, 'Bazillie Leaf', 'Vegetables'),
        (68, 'Oregano Leaf', 'Vegetables'),
        (69, 'Mint Leaf', 'Vegetables'),
        (70, 'Nurs Cooking Cream', 'Pastry'),
        (71, 'Bread', 'Pastry'),
        (72, 'Apple Vinegar', 'Pastry'),
        (73, 'Yellow Mustard', 'Pastry'),
        (74, 'Tomatoes Ketchup', 'Pastry'),
        (75, 'Emborg Butter', 'Pastry'),
        (76, 'Cheddar', 'Pastry'),
        (77, 'Mozarella', 'Pastry'),
        (78, 'Leing Sugar', 'Pastry'),
        (79, 'White Sugar', 'Pastry'),
        (80, 'Yeast', 'Pastry'),
        (81, 'Flour', 'Pastry'),
        (82, 'Egg', 'Protein'),
        (83, 'Vinegar', 'Pastry'),
        (84, 'Iru(Locust Beans)', 'Grains'),
        (85, 'Orgaic Guinea', 'Grains'),
        (86, 'Chich Peas', 'Grains'),
        (87, 'Black Pepper Seed', 'Grains'),
        (88, 'Sesame Seed', 'Grains'),
        (89, 'Vegetable Oil', 'Oil'),
        (90, 'Palm Oil', 'Oil'),
        (91, 'Olive Oil', 'Oil'),
        (92, 'Sesame Oil', 'Oil'),
        (93, 'Grapes', 'Berry'),
        (94, 'Blueberry', 'Berry'),
        (95, 'Strawberry', 'Berry'),
        (96, 'Red Currants', 'Berry'),
        (97, 'Crayfish', 'Seasoning'),
        (98, 'Knorr Maggi', 'Seasoning'),
        (99, 'Oyster Sauce', 'Seasoning'),
        (100, 'Knorr (all in one)', 'Seasoning'),
        (101, 'Fish Sauce', 'Sauce'),
        (102, 'Dark Soy Sauce', 'Sauce'),
        (103, 'Parmesan Cheese', 'Seasoning'),
        (104, 'Cajun Spice', 'Spice'),
        (105, 'Comino molido spice', 'Spice'),
        (106, 'Halian Spice', 'Spice'),
        (107, 'Tatelyle Spice', 'Spice'),
        (108, 'Curry Powder', 'Seasoning'),
        (109, 'Maggi', 'Seasoning'),
        (110, 'Cinnamon', 'Seasoning'),
        (111, 'Papriko', 'Seasoning'),
        (112, 'Pepper Soup Spice', 'Spice'),
        (113, 'Thyme', 'Seasoning'),
        (114, 'Crab', 'Seafood'),
        (115, 'Shrimps', 'Seafood'),
        (116, 'Calamaii', 'Seafood'),
        (117, 'Prawns', 'Seafood'),
        (118, 'Baracoda Fish', 'Seafood'),
        (119, 'Sniper Fish', 'Seafood'),
        (120, 'Titus Fish', 'Seafood'),
        (121, 'Stock Fish', 'Seafood'),
        (122, 'Dry Cat Fish', 'Seafood'),
        (123, 'Chicken Sausage', 'Protein'),
        (124, 'Bacon', 'Protein'),
        (125, 'Shaki', 'Protein'),
        (126, 'Cow Leg', 'Protein'),
        (127, 'Cow Head', 'Protein'),
        (128, 'Topside Beef', 'Protein'),
        (129, 'Turkey Breast', 'Protein'),
        (130, 'Beef Top Sirloin', 'Protein'),
        (131, 'Dispenser', 'Water'),
        (132, 'Nestle Bottle Water', 'Water'),
        (133, 'Marker', 'Stationary'),
        (134, 'Book', 'Stationary')
    )
    INSERT INTO inventory_items (
        team_id, special_id, item_name, category,
        unit, quantity, minimum_stock, unit_value, created_by
    )
    SELECT
        v_team_id,
        'CSV-' || lpad(source_no::TEXT, 4, '0'),
        item_name,
        category,
        'kg',
        0,
        0,
        0,
        v_supervisor_id
    FROM source_rows
    ON CONFLICT (team_id, special_id) DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    RAISE NOTICE 'Inserted % inventory items.', v_inserted;
END
$import$;

COMMIT;
