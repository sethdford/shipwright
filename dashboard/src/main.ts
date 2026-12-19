// Fleet Command Dashboard - Main Entry Point
// Boots WebSocket, router, header, modals, and registers all views

import {
  detectCompletions,
  renderAlertBanner,
  renderCostTicker,
  setupHeader,
  updateAmbientIndicator,
  updateEmergencyBrakeVisibility,
} from "./components/header";
import { setupBulkActions, setupInterventionModal } from "./components/modal";
import { registerView, setupRouter } from "./core/router";
import { store } from "./core/state";
import { connect } from "./core/ws";
import { activityView } from "./views/activity";
import { agentsView } from "./views/agents";
import { insightsView } from "./views/insights";
import { machinesView } from "./views/machines";
import { metricsView } from "./views/metrics";
// Views
import { overviewView } from "./views/overview";
import { pipelinesView } from "./views/pipelines";
import { qualityView } from "./views/quality";
import { teamView } from "./views/team";
import { timelineView } from "./views/timeline";

// Register all active views (retired legacy hashes show their HTML retirement notice)
registerView("overview", overviewView);
registerView("agents", agentsView);
registerView("pipelines", pipelinesView);
registerView("timeline", timelineView);
registerView("activity", activityView);
registerView("metrics", metricsView);
registerView("machines", machinesView);
registerView("insights", insightsView);
registerView("team", teamView);
registerView("quality", qualityView);

// Setup header (user menu, daemon control, emergency brake)
setupHeader();

// Setup shared modals
setupInterventionModal();
setupBulkActions();

// Setup tab routing
setupRouter();

// Subscribe to fleet state for global UI updates
store.subscribe("fleetState", (data) => {
  if (!data) return;
  renderCostTicker(data);
  renderAlertBanner(data);
  updateEmergencyBrakeVisibility(data);
  updateAmbientIndicator(data);
  detectCompletions(data);
});

// Connect WebSocket
connect();
