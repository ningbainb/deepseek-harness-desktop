import { ASSET_PATH } from "../../core/island.js";
export { OUTFITS, UNLOCKS } from "../../core/island.js";
export const outfitName = (id, t) => t(`island.outfit.${id}`);
export const artUrl = (name) => ASSET_PATH + '?file=' + encodeURIComponent(name) + '&v=3';
