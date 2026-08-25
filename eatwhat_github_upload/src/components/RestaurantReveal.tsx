import { useState, type CSSProperties } from "react";
import { Clock3, Navigation, Star, Utensils, WalletCards } from "lucide-react";
import FoodStamp from "./FoodStamp.tsx";
import { foodPhotoForRestaurant } from "../prototype/food-photo-quality.ts";
import type { PrototypeRestaurant } from "../prototype/types.ts";

type RestaurantRevealProps = {
  restaurant: PrototypeRestaurant;
  reason: string;
};

function displayDistance(distance: number | null): string {
  if (distance === null) return "距离未知";
  return distance < 1000 ? `${distance}m` : `${(distance / 1000).toFixed(1)}km`;
}

function displayCost(cost: number | null): string {
  return cost === null ? "人均待确认" : `人均 ¥${Math.round(cost)}`;
}

function RestaurantPhoto({ restaurant }: { restaurant: PrototypeRestaurant }) {
  const [failed, setFailed] = useState(false);
  const preferredPhoto = foodPhotoForRestaurant(restaurant)?.url ?? restaurant.photo_url;
  if (!preferredPhoto || failed) {
    return (
      <div className="photo-fallback" aria-hidden="true">
        <Utensils size={42} />
      </div>
    );
  }
  return (
    <img
      className="restaurant-photo"
      src={preferredPhoto}
      alt={`${restaurant.name} 的菜品图`}
      onError={() => setFailed(true)}
    />
  );
}

export default function RestaurantReveal({ restaurant, reason }: RestaurantRevealProps) {
  const revealImage = foodPhotoForRestaurant(restaurant)?.url ?? restaurant.photo_url;
  return (
    <article
      className="hero-restaurant"
      style={revealImage ? { "--reveal-image": `url("${revealImage}")` } as CSSProperties : undefined}
    >
      <div className="reveal-backdrop" aria-hidden="true" />
      <div className="reveal-photo">
        <RestaurantPhoto restaurant={restaurant} />
        <FoodStamp />
      </div>
      <div className="hero-content">
        <p className="restaurant-category">
          {restaurant.cuisine_group} · {restaurant.specific_category}
        </p>
        <h2>{restaurant.name}</h2>
        <div className="facts" aria-label="餐厅信息">
          {restaurant.rating !== null && (
            <span>
              <Star size={15} fill="currentColor" /> {restaurant.rating.toFixed(1)}
            </span>
          )}
          <span>
            <Navigation size={15} /> {displayDistance(restaurant.distance)}
          </span>
          <span>
            <WalletCards size={15} /> {displayCost(restaurant.cost)}
          </span>
        </div>
        <p className="reason">{reason}</p>
        {restaurant.opentime_today && (
          <p className="open-time">
            <Clock3 size={15} /> 今日 {restaurant.opentime_today}
          </p>
        )}
      </div>
    </article>
  );
}
