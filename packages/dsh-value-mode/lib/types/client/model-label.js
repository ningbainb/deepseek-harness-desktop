import { isCompleteModelRoute, isPendingBaiModel } from "../core/config.js";
import { currentValueModeDictionary } from "./locales.js";
export function formatValueModeModelLabel(route) {
    const copy = currentValueModeDictionary();
    if (isPendingBaiModel(route))
        return copy.modelRequiresBaiSignIn;
    return isCompleteModelRoute(route) ? `${route.provider} / ${route.model}` : copy.notSelected;
}
