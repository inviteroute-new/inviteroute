"use strict";

const trackerData = window.inviteRouteTrackers;
const routeData = window.inviteRouteRoutes;

const sourceSelect = document.getElementById("source-select");
const targetSelect = document.getElementById("target-select");
const results = document.getElementById("results");
const resultsTitle = document.getElementById("results-title");
const routeResults = document.getElementById("route-results");
const unknownWaitOption = document.getElementById("unknownwait");
const fewestOption = document.getElementById("fewest");
const trackerInfoOption = document.getElementById("showtrackerinfo");
const maxHopsSelect = document.getElementById("max-hops");
const settingsToggle = document.getElementById("settings-toggle");
const settingsPanel = document.getElementById("settings-panel");

settingsToggle.addEventListener("click", () => {
	const expanded = settingsToggle.getAttribute("aria-expanded") === "true";
	settingsToggle.setAttribute("aria-expanded", String(!expanded));
	settingsPanel.hidden = expanded;
});

const fillTrackerOptions = select => {
	trackerData.forEach(tracker => {
		const option = document.createElement("option");
		option.value = tracker.id;
		option.textContent = tracker.id + ": " + tracker.name;
		select.append(option);
	});
};

fillTrackerOptions(sourceSelect);
fillTrackerOptions(targetSelect);

const outgoingRoutes = new Map(trackerData.map(tracker => [tracker.id, []]));
const incomingRoutes = new Map(trackerData.map(tracker => [tracker.id, []]));
routeData.forEach(route => {
	outgoingRoutes.get(route.source).push(route);
	incomingRoutes.get(route.target).push(route);
});

const totalNetworkWait = routeData.reduce((total, route) => total + (Number(route.days) || 0), 0);
const hopWeight = totalNetworkWait + 1;
const getUnknownPenalty = settings => hopWeight * (settings.fewest ? trackerData.length + 1 : 1);

const getTracker = id => trackerData.find(tracker => tracker.id === id);

const getSettings = () => ({
	assumeUnknown: unknownWaitOption.checked,
	fewest: fewestOption.checked,
	explain: trackerInfoOption.checked,
	maxHops: Number(maxHopsSelect.value)
});

const calculatePaths = (start, reverse, settings, includeUnknown, penalizeUnknown) => {
	const trackerIds = trackerData.map(tracker => tracker.id);
	const hopLimit = Math.min(settings.maxHops, Math.max(0, trackerIds.length - 1));
	const stateKey = (id, hops) => id + "\u0000" + hops;
	const startState = stateKey(start, 0);
	const distances = new Map([[startState, 0]]);
	const previous = new Map();

	for (let hops = 0; hops < hopLimit; hops++) {
		trackerIds.forEach(id => {
			const currentState = stateKey(id, hops);
			const currentDistance = distances.get(currentState);
			if (!Number.isFinite(currentDistance)) return;

			const adjacent = (reverse ? incomingRoutes : outgoingRoutes).get(id) || [];
			adjacent.forEach(route => {
				if (!includeUnknown && route.unknown) return;
				const next = reverse ? route.source : route.target;
				const nextState = stateKey(next, hops + 1);
				const days = Number(route.days) || 0;
				const cost = days
					+ (settings.fewest ? hopWeight : 0)
					+ (penalizeUnknown && route.unknown ? getUnknownPenalty(settings) : 0);
				const distance = currentDistance + cost;
				if (distance < (distances.get(nextState) ?? Infinity)) {
					distances.set(nextState, distance);
					previous.set(nextState, {state: currentState, route});
				}
			});
		});
	}

	const paths = new Map();
	trackerIds.forEach(id => {
		if (id === start) return;
		let bestState = null;
		let bestDistance = Infinity;
		for (let hops = 1; hops <= hopLimit; hops++) {
			const candidateState = stateKey(id, hops);
			const candidateDistance = distances.get(candidateState) ?? Infinity;
			if (candidateDistance < bestDistance) {
				bestState = candidateState;
				bestDistance = candidateDistance;
			}
		}
		if (bestState === null) return;

		const path = [];
		let currentState = bestState;
		while (currentState !== startState) {
			const entry = previous.get(currentState);
			if (!entry) {
				path.length = 0;
				break;
			}
			if (reverse) path.push(entry.route);
			else path.unshift(entry.route);
			currentState = entry.state;
		}
		if (path.length) paths.set(id, path);
	});
	return paths;
};

const getBestPaths = (start, reverse, settings) => {
	if (settings.assumeUnknown)
		return calculatePaths(start, reverse, settings, true, false);

	const knownPaths = calculatePaths(start, reverse, settings, false, false);
	const fallbackPaths = calculatePaths(start, reverse, settings, true, true);
	fallbackPaths.forEach((path, id) => {
		if (!knownPaths.has(id)) knownPaths.set(id, path);
	});
	return knownPaths;
};

const getPathDays = path => path.reduce((total, route) => total + (Number(route.days) || 0), 0);
const pathHasUnknown = path => path.some(route => route.unknown);
const getPathCost = (path, settings) => path.reduce((total, route) => {
	return total
		+ (Number(route.days) || 0)
		+ (settings.fewest ? hopWeight : 0)
		+ (!settings.assumeUnknown && route.unknown ? getUnknownPenalty(settings) : 0);
}, 0);

const clearResults = () => {
	resultsTitle.textContent = "";
	routeResults.replaceChildren();
};

const hideResults = () => {
	clearResults();
	results.hidden = true;
};

const showMessage = message => {
	clearResults();
	results.hidden = false;
	resultsTitle.textContent = message;
};

const getWaitLabel = path => {
	const days = getPathDays(path);
	const unknown = pathHasUnknown(path);
	return (unknown ? (days > 0 ? "at least " : "") : "")
		+ (unknown && !days ? "unknown" : days + (days === 1 ? " day" : " days"));
};

const renderRouteCard = (source, target, path, settings) => {
	const article = document.createElement("article");
	article.className = "route-card";

	const heading = document.createElement("div");
	heading.className = "route-card-heading";
	const title = document.createElement("h3");
	title.textContent = getTracker(source).name + " → " + getTracker(target).name;
	const meta = document.createElement("p");
	meta.className = "route-card-meta";
	meta.textContent = path.length + (path.length === 1 ? " hop" : " hops") + " · " + getWaitLabel(path);
	heading.append(title, meta);
	article.append(heading);

	const steps = document.createElement("ol");
	steps.className = "route-steps";
	path.forEach(route => {
		const item = document.createElement("li");
		const content = document.createElement("div");
		content.className = "step-content";

		const stepTitle = document.createElement("div");
		stepTitle.className = "step-title";
		stepTitle.textContent = getTracker(route.source).name + " → " + getTracker(route.target).name;

		const badge = document.createElement("span");
		badge.className = route.unknown ? "wait-label wait-unknown" : "wait-label";
		badge.textContent = route.wait;

		const information = document.createElement("div");
		information.className = "step-information";
		information.innerHTML = (settings.explain && route.explained) || route.info || "No additional information.";

		content.append(stepTitle, badge, information);
		if (route.checked) {
			const checked = document.createElement("p");
			checked.className = "last-checked";
			checked.textContent = "Last checked " + route.checked;
			content.append(checked);
		}
		item.append(content);
		steps.append(item);
	});
	article.append(steps);
	return article;
};

const sortResults = (routes, settings) => routes.sort((a, b) => {
	const difference = getPathCost(a.path, settings) - getPathCost(b.path, settings);
	if (difference) return difference;
	return getTracker(a.source).name.localeCompare(getTracker(b.source).name)
		|| getTracker(a.target).name.localeCompare(getTracker(b.target).name);
});

const renderRoutes = (summaryText, routes, settings) => {
	clearResults();
	results.hidden = false;
	resultsTitle.textContent = summaryText;
	sortResults(routes, settings).forEach(route => {
		routeResults.append(renderRouteCard(route.source, route.target, route.path, settings));
	});
};

const getHopLimitSuffix = settings => settings.maxHops < trackerData.length - 1
	? " within the selected " + settings.maxHops + "-hop limit"
	: "";

const runSearch = () => {
	const source = sourceSelect.value;
	const target = targetSelect.value;
	const settings = getSettings();

	if (!source && !target) {
		hideResults();
		return;
	}
	if (source && target && source === target) {
		showMessage("Choose two different trackers, or leave one field empty.");
		return;
	}

	if (source && target) {
		if (!(outgoingRoutes.get(source) || []).length) {
			showMessage(getTracker(source).name + " has no outgoing routes.");
			return;
		}
		if (!(incomingRoutes.get(target) || []).length) {
			showMessage(getTracker(target).name + " has no incoming routes.");
			return;
		}
		const path = getBestPaths(source, false, settings).get(target);
		if (!path) {
			showMessage("No route found" + getHopLimitSuffix(settings) + ".");
			return;
		}
		renderRoutes("1 route found.", [
			{source, target, path}
		], settings);
		return;
	}

	if (source) {
		if (!(outgoingRoutes.get(source) || []).length) {
			showMessage(getTracker(source).name + " has no outgoing routes.");
			return;
		}
		const paths = getBestPaths(source, false, settings);
		const routes = [...paths.entries()]
			.map(([destination, path]) => ({source, target: destination, path}));
		if (!routes.length) {
			showMessage("No reachable trackers found" + getHopLimitSuffix(settings) + ".");
			return;
		}
		renderRoutes(routes.length + " reachable " + (routes.length === 1 ? "tracker." : "trackers."), routes, settings);
		return;
	}

	if (!(incomingRoutes.get(target) || []).length) {
		showMessage(getTracker(target).name + " has no incoming routes.");
		return;
	}
	const paths = getBestPaths(target, true, settings);
	const routes = [...paths.entries()]
		.map(([origin, path]) => ({source: origin, target, path}));
	if (!routes.length) {
		showMessage("No trackers can reach this destination" + getHopLimitSuffix(settings) + ".");
		return;
	}
	renderRoutes(routes.length + (routes.length === 1 ? " tracker can reach this destination." : " trackers can reach this destination."), routes, settings);
};

document.getElementById("swap").addEventListener("click", () => {
	const source = sourceSelect.value;
	sourceSelect.value = targetSelect.value;
	targetSelect.value = source;
	runSearch();
});

[sourceSelect, targetSelect].forEach(control => {
	control.addEventListener("change", runSearch);
});

[unknownWaitOption, fewestOption, trackerInfoOption, maxHopsSelect].forEach(control => {
	control.addEventListener("change", () => {
		if (sourceSelect.value || targetSelect.value) runSearch();
	});
});

window.addEventListener("pageshow", runSearch);
