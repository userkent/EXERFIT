/* FILE PURPOSE: Renders, loads, renames, navigates, and deletes saved routes. */
/* =========================================================
   FILE: saved-routes.js
   PURPOSE: Manages the Saved Routes floating panel and Add Route library.
   Planned routes can be navigated; recorded routes are viewable GPS tracks.
========================================================= */
import { getUserData, saveUserData } from "./storage.js";
import { drawPlannedRoute, showDestination, refreshDataLayers } from "./map.js";
import { normalizeRouteGeometry } from "./route-geometry.js";
import { startNavigation } from "./navigation.js";
import {
  openModal,
  showToast,
  formatDistance,
  formatDuration,
  escapeHTML,
  refreshIcons,
} from "./ui.js";

function routePoints(route) {
  return normalizeRouteGeometry(
    route.geometrySegments || route.geometry || route.coordinates,
  ).coordinates;
}

function routeEndpoints(route) {
  const points = routePoints(route);
  if (!points.length) return { start: route.start, destination: route.destination };
  const first = points[0];
  const last = points[points.length - 1];
  return {
    start: route.start || { lon: first[0], lat: first[1], name: "Recorded start" },
    destination:
      route.destination || {
        lon: last[0],
        lat: last[1],
        name: route.routeType === "recorded" ? "Recorded finish" : "Destination",
      },
  };
}

export function mountSavedRoutesPanel(container) {
  const routes = getUserData().routes;
  const list = routes.length
    ? routes
        .map((route) => {
          const recorded = route.routeType === "recorded";
          const endpoints = routeEndpoints(route);
          const startName = endpoints.start?.name || (recorded ? "Recorded start" : "Start");
          const finishName = endpoints.destination?.name || (recorded ? "Recorded finish" : "Destination");
          const actions = recorded
            ? `<button class="button button-primary" type="button" data-view-route="${escapeHTML(route.id)}"><i data-lucide="map"></i> View track</button>`
            : `<button class="button button-secondary" type="button" data-view-route="${escapeHTML(route.id)}"><i data-lucide="eye"></i> View</button><button class="button button-primary" type="button" data-navigate-route="${escapeHTML(route.id)}"><i data-lucide="navigation"></i> Navigate</button>`;
          return `
    <article class="list-card">
      <div class="list-card-top"><div><h3>${escapeHTML(route.name || (recorded ? "Recorded route" : "Saved route"))}</h3><p>${escapeHTML(startName)} → ${escapeHTML(finishName)}</p></div><span class="recording-status ${recorded ? "recording" : ""}">${recorded ? "Recorded" : escapeHTML(route.mode || "walking")}</span></div>
      <div class="list-card-meta"><span><i data-lucide="route"></i>${formatDistance(route.distanceMeters)}</span><span><i data-lucide="clock"></i>${formatDuration((route.durationSeconds || 0) * 1000)}</span><span><i data-lucide="calendar"></i>${new Date(route.createdAt || Date.now()).toLocaleDateString()}</span>${recorded && route.pointCount ? `<span><i data-lucide="map-pin"></i>${Number(route.pointCount)} GPS points</span>` : ""}</div>
      <div class="list-card-actions">${actions}<button class="button button-secondary" type="button" data-rename-route="${escapeHTML(route.id)}"><i data-lucide="pencil"></i> Rename</button><button class="button button-danger" type="button" data-delete-route="${escapeHTML(route.id)}"><i data-lucide="trash-2"></i></button></div>
    </article>`;
        })
        .join("")
    : `<div class="empty-state"><i data-lucide="route"></i><strong>No saved routes yet</strong><p>Search a destination to save a planned route, or finish a GPS recording to add an actual traveled track.</p></div>`;
  container.innerHTML = `<p class="panel-intro">Your route library stores planned journeys and completed GPS tracks separately from the History activity list.</p><div class="panel-section-title"><span>Your routes</span><small>${routes.length} saved</small></div><div class="panel-list">${list}</div>`;
  container.dataset.panel = "routes";
  refreshIcons(container);

  container.querySelectorAll("[data-view-route]").forEach((button) =>
    button.addEventListener("click", () => {
      const route = routes.find((item) => item.id === button.dataset.viewRoute);
      if (!route) return;
      const geometry = route.geometrySegments || route.geometry || route.coordinates;
      const line = drawPlannedRoute(geometry);
      if (!line) {
        showToast("This saved route has no valid GPS geometry to display.", "warning");
        return;
      }
      const endpoints = routeEndpoints(route);
      if (Number.isFinite(Number(endpoints.destination?.lat)) && Number.isFinite(Number(endpoints.destination?.lon))) {
        showDestination(
          Number(endpoints.destination.lat),
          Number(endpoints.destination.lon),
          endpoints.destination.name || (route.routeType === "recorded" ? "Recorded finish" : "Destination"),
        );
      }
      window.dispatchEvent(
        new CustomEvent("exerfit:open-panel", {
          detail: { panel: "overview" },
        }),
      );
      showToast(
        route.routeType === "recorded"
          ? `Showing recorded track: ${route.name}.`
          : `Showing ${route.name} on the map.`,
        "info",
      );
    }),
  );

  container.querySelectorAll("[data-navigate-route]").forEach((button) =>
    button.addEventListener("click", () => {
      const route = routes.find(
        (item) => item.id === button.dataset.navigateRoute,
      );
      if (!route || route.routeType === "recorded") return;
      startNavigation(route);
      const endpoints = routeEndpoints(route);
      if (Number.isFinite(Number(endpoints.destination?.lat)) && Number.isFinite(Number(endpoints.destination?.lon))) {
        showDestination(
          Number(endpoints.destination.lat),
          Number(endpoints.destination.lon),
          endpoints.destination.name || "Destination",
        );
      }
      window.dispatchEvent(
        new CustomEvent("exerfit:open-panel", {
          detail: { panel: "activity" },
        }),
      );
    }),
  );

  container.querySelectorAll("[data-rename-route]").forEach((button) =>
    button.addEventListener("click", () => {
      const route = routes.find(
        (item) => item.id === button.dataset.renameRoute,
      );
      if (!route) return;
      openModal({
        title: "Rename route",
        content: `<label class="form-field"><span>Route name</span><input class="modal-form-input" id="rename-route-input" maxlength="60" value="${escapeHTML(route.name || "Saved route")}"></label>`,
        confirmText: "Save name",
        onConfirm: (close) => {
          const name = document
            .getElementById("rename-route-input")
            .value.trim();
          if (!name) {
            showToast("Enter a route name.", "warning");
            return;
          }
          const data = getUserData();
          const target = data.routes.find((item) => item.id === route.id);
          if (!target) return;
          target.name = name;
          if (!saveUserData(data)) {
            showToast("The route name could not be saved.", "error");
            return;
          }
          close();
          mountSavedRoutesPanel(container);
          refreshDataLayers();
          showToast("Route name updated.");
        },
      });
    }),
  );

  container.querySelectorAll("[data-delete-route]").forEach((button) =>
    button.addEventListener("click", () => {
      const route = routes.find(
        (item) => item.id === button.dataset.deleteRoute,
      );
      if (!route) return;
      const recorded = route.routeType === "recorded";
      openModal({
        title: recorded ? "Delete recorded route?" : "Delete saved route?",
        content: `<p><strong>${escapeHTML(route.name || "Saved route")}</strong> will be removed from your route library. ${recorded ? "Its completed activity will remain in History." : "Completed activity records will not be affected."}</p>`,
        confirmText: "Delete route",
        confirmVariant: "button-danger",
        onConfirm: (close) => {
          const data = getUserData();
          data.routes = data.routes.filter((item) => item.id !== route.id);
          if (!saveUserData(data)) {
            showToast("The route could not be deleted.", "error");
            return;
          }
          close();
          mountSavedRoutesPanel(container);
          refreshDataLayers();
          showToast("Saved route deleted.", "info");
        },
      });
    }),
  );
}
