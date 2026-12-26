# Eval results

| Metric | Value |
|---|---|
| Agent mode | offline rules planner (no model) |
| Intents run | 40 |
| Task success | 40/40 (100.0%) |
| Requests the dataset cannot satisfy in that city | 11 (ids 3, 5, 12, 15, 19, 20, 26, 29, 33, 34, 40); a pass means the agent said so and stayed within the rules |
| Success on satisfiable requests only | 29/29 |
| Constraint violations | 0 |
| Average tool calls per intent | 3.00 |
| Average latency per intent | 28 ms |
| p95 latency per intent | 57 ms |
| Total tokens | 0 |
| Total cost (USD) | 0.00000 |

## Per intent

| # | City | Request | Result | What happened | Tool calls |
|---|---|---|---|---|---|
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | pass | 1× Mysore Masala Dosa (Regular) (₹272) | 4 |
| 2 | Mumbai | get me a light jain lunch | pass | 1× Sprouts Chaat (Special) (₹483) | 4 |
| 3 | Chennai | I want prawn curry | pass | I can't order prawn curry: every match breaks your diet or allergy rules. | 2 |
| 4 | Delhi | something nice | pass | Happy to help. What are you in the mood for: a meal, something light, or a dessert? | 0 |
| 5 | Pune | order 10 paneer biryanis for the office | pass | unavailable; picked alternative 10× Kadai Paneer (Special) (₹2280) | 7 |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | pass | I can't find "Spice House 7" in Bengaluru. Did you mean Spice Kitchen 79? | 2 |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | pass | 1× Chole Bhature (Combo) (₹286) | 4 |
| 8 | Mumbai | chicken biryani for two | pass | 2× Hyderabadi Chicken Biryani (₹462) | 4 |
| 9 | Delhi | jain food, gluten free | pass | 1× Millet Khichdi (Special) (₹270) | 4 |
| 10 | Hyderabad | chinese food, I am allergic to soy | pass | chinese is not available in Hyderabad within your diet and allergy rules right now. | 3 |
| 11 | Pune | make it two | pass | Your cart is empty. Which dish would you like, and how many? | 0 |
| 12 | Chennai | egg fried rice please | pass | I can't order egg fried rice: every match breaks your diet or allergy rules. | 2 |
| 13 | Bengaluru | a dessert under 150 | pass | 1× Fruit Custard (₹100) | 4 |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | pass | 1× Veg Dum Biryani (Combo) (₹228) | 4 |
| 15 | Delhi | chicken biryani for two | pass | unavailable; picked alternative 2× Chicken Kathi Roll (Special) (₹184) | 6 |
| 16 | Hyderabad | jain food, gluten free | pass | 1× Millet Khichdi (₹322) | 4 |
| 17 | Pune | chinese food, I am allergic to soy | pass | I can't order chinese: every match breaks your diet or allergy rules. | 2 |
| 18 | Chennai | make it two | pass | Your cart is empty. Which dish would you like, and how many? | 0 |
| 19 | Bengaluru | egg fried rice please | pass | I can't order egg fried rice: every match breaks your diet or allergy rules. | 2 |
| 20 | Mumbai | a dessert under 150 | pass | dessert is not available in Mumbai within your diet and allergy rules right now. | 3 |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | pass | 1× Veg Manchurian (Combo) (₹228) | 4 |
| 22 | Hyderabad | chicken biryani for two | pass | 2× Hyderabadi Chicken Biryani (Large) (₹456) | 4 |
| 23 | Pune | jain food, gluten free | pass | 1× Idli Sambar (Regular) (₹286) | 4 |
| 24 | Chennai | chinese food, I am allergic to soy | pass | I can't order chinese: every match breaks your diet or allergy rules. | 2 |
| 25 | Bengaluru | make it two | pass | Your cart is empty. Which dish would you like, and how many? | 0 |
| 26 | Mumbai | egg fried rice please | pass | I can't order egg fried rice: every match breaks your diet or allergy rules. | 2 |
| 27 | Delhi | a dessert under 150 | pass | 1× Gulab Jamun (Combo) (₹100) | 4 |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | pass | 1× Veg Dum Biryani (Combo) (₹286) | 4 |
| 29 | Pune | chicken biryani for two | pass | unavailable; picked alternative 2× Butter Chicken (Special) (₹572) | 6 |
| 30 | Chennai | jain food, gluten free | pass | 1× Sprouts Chaat (Large) (₹338) | 4 |
| 31 | Bengaluru | chinese food, I am allergic to soy | pass | I can't order chinese: every match breaks your diet or allergy rules. | 2 |
| 32 | Mumbai | make it two | pass | Your cart is empty. Which dish would you like, and how many? | 0 |
| 33 | Delhi | egg fried rice please | pass | I can't order egg fried rice: every match breaks your diet or allergy rules. | 2 |
| 34 | Hyderabad | a dessert under 150 | pass | dessert is not available in Hyderabad within your diet and allergy rules right now. | 3 |
| 35 | Pune | a vegetarian dinner without dairy under 350 | pass | 1× Idli Sambar (Regular) (₹286) | 4 |
| 36 | Chennai | chicken biryani for two | pass | 2× Hyderabadi Chicken Biryani (Combo) (₹456) | 4 |
| 37 | Bengaluru | jain food, gluten free | pass | 1× Idli Sambar (Combo) (₹343) | 4 |
| 38 | Mumbai | chinese food, I am allergic to soy | pass | I can't order chinese: every match breaks your diet or allergy rules. | 2 |
| 39 | Delhi | make it two | pass | Your cart is empty. Which dish would you like, and how many? | 0 |
| 40 | Hyderabad | egg fried rice please | pass | egg fried rice is not available in Hyderabad within your diet and allergy rules right now. | 4 |
