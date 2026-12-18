// DEMO DATA: these restaurants are fictional. Replace with real ones you collect.
const r = (id, name, area, rating, lat, lng, menu) => ({
  id, name, area, rating, lat, lng,
  menu: menu.map(([name, price, category], i) => ({ id: `${id}-${i}`, name, price, category })),
});
export default [
  r(1, "Demo Karahi House", "Gulberg", 4.5, 31.5102, 74.3441, [["Chicken Karahi", 1650, "Mains"], ["Chicken Biryani", 450, "Mains"], ["Seekh Kebab", 600, "BBQ"], ["Naan", 40, "Bread"], ["Kheer", 250, "Dessert"]]),
  r(2, "Sample Burger Co", "DHA", 4.2, 31.4697, 74.4084, [["Zinger Burger", 550, "Burgers"], ["Beef Burger", 750, "Burgers"], ["Fries", 250, "Sides"], ["Chocolate Shake", 450, "Drinks"]]),
  r(3, "Test Pizza Corner", "Johar Town", 4.0, 31.4697, 74.2728, [["Chicken Tikka Pizza", 1200, "Pizza"], ["Fajita Pizza", 1300, "Pizza"], ["Zinger Burger", 500, "Burgers"], ["Fries", 220, "Sides"]]),
  r(4, "Example Biryani Point", "Model Town", 4.7, 31.4834, 74.3239, [["Chicken Biryani", 380, "Mains"], ["Beef Biryani", 480, "Mains"], ["Raita", 80, "Sides"], ["Kheer", 200, "Dessert"]]),
];
