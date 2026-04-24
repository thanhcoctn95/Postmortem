// ─── Main World Network Interceptor ──────────────────────
// Runs in MAIN world to intercept fetch/XHR and capture HTTP methods + details
// Communicates with content script via window.postMessage

(() => {
	if (window.__icInterceptorActive) return;
	window.__icInterceptorActive = true;

	var MAX_BODY_SIZE = 100 * 1024; // 100KB limit for captured bodies
	var _reqId = 0;

	function nextReqId() {
		return "__ic_" + ++_reqId + "_" + Date.now();
	}

	function truncateBody(body) {
		if (body == null) return null;
		if (typeof body !== "string") return null;
		if (body.length > MAX_BODY_SIZE)
			return body.substring(0, MAX_BODY_SIZE) + "\n...[truncated]";
		return body;
	}

	function headersToObject(headers) {
		var obj = {};
		if (!headers) return obj;
		try {
			if (typeof headers.forEach === "function") {
				headers.forEach((value, key) => {
					obj[key] = value;
				});
			} else if (typeof headers === "object" && !(headers instanceof Headers)) {
				// Plain object
				for (var key in headers) {
					if (Object.hasOwn(headers, key)) {
						obj[key.toLowerCase()] = headers[key];
					}
				}
			}
		} catch (e) {
			/* ignore */
		}
		return obj;
	}

	function isTextContentType(ct) {
		if (!ct) return false;
		return (
			ct.includes("json") ||
			ct.includes("text") ||
			ct.includes("xml") ||
			ct.includes("javascript") ||
			ct.includes("html") ||
			ct.includes("css") ||
			ct.includes("form-urlencoded")
		);
	}

	function extractRequestBody(input, init) {
		try {
			if (init && init.body != null) {
				if (typeof init.body === "string") return truncateBody(init.body);
				if (init.body instanceof URLSearchParams)
					return truncateBody(init.body.toString());
				if (init.body instanceof FormData) {
					var parts = [];
					init.body.forEach((val, key) => {
						if (typeof val === "string") {
							parts.push(key + "=" + val);
						} else {
							parts.push(key + "=[File: " + (val.name || "blob") + "]");
						}
					});
					return truncateBody(parts.join("&"));
				}
				if (init.body instanceof ArrayBuffer || init.body instanceof Blob) {
					return (
						"[Binary data: " +
						(init.body.size || init.body.byteLength || 0) +
						" bytes]"
					);
				}
				return "[Body: " + typeof init.body + "]";
			}
			// Request object with body
			if (input instanceof Request && input.body) {
				return "[Request body - stream]";
			}
		} catch (e) {
			/* ignore */
		}
		return null;
	}

	// ─── Fetch Interception ───────────────────────────────────

	var _fetch = window.fetch;
	window.fetch = function (input, init) {
		var reqId = nextReqId();
		var method, url, requestHeaders, requestBody;

		try {
			method = (init && init.method ? init.method : "GET").toUpperCase();
			url =
				typeof input === "string" ? input : input && input.url ? input.url : "";

			// Capture request headers
			requestHeaders = {};
			if (init && init.headers) {
				requestHeaders = headersToObject(
					init.headers instanceof Headers
						? init.headers
						: new Headers(init.headers),
				);
			} else if (input instanceof Request) {
				requestHeaders = headersToObject(input.headers);
			}

			// Capture request body
			requestBody = extractRequestBody(input, init);

			// Send method info immediately
			if (url) {
				window.postMessage(
					{ _ic: "method", url: url, method: method, reqId: reqId },
					"*",
				);
			}
		} catch (e) {
			/* ignore */
		}

		var result = _fetch.apply(this, arguments);

		// Capture response details asynchronously
		result
			.then((response) => {
				try {
					var responseHeaders = headersToObject(response.headers);
					var contentType = response.headers.get("content-type") || "";
					var status = response.status;
					var statusText = response.statusText;

					// Only read response body for text-based content types
					if (isTextContentType(contentType)) {
						response
							.clone()
							.text()
							.then((text) => {
								window.postMessage(
									{
										_ic: "detail",
										reqId: reqId,
										url: url,
										method: method,
										status: status,
										statusText: statusText,
										requestHeaders: requestHeaders,
										requestBody: requestBody,
										responseHeaders: responseHeaders,
										responseBody: truncateBody(text),
										responseType: contentType,
										timestamp: Date.now(),
									},
									"*",
								);
							})
							.catch(() => {
								// Body read failed, send detail without body
								window.postMessage(
									{
										_ic: "detail",
										reqId: reqId,
										url: url,
										method: method,
										status: status,
										statusText: statusText,
										requestHeaders: requestHeaders,
										requestBody: requestBody,
										responseHeaders: responseHeaders,
										responseBody: null,
										responseType: contentType,
										timestamp: Date.now(),
									},
									"*",
								);
							});
					} else {
						// Non-text content - send headers only
						window.postMessage(
							{
								_ic: "detail",
								reqId: reqId,
								url: url,
								method: method,
								status: status,
								statusText: statusText,
								requestHeaders: requestHeaders,
								requestBody: requestBody,
								responseHeaders: responseHeaders,
								responseBody: "[Binary: " + contentType + "]",
								responseType: contentType,
								timestamp: Date.now(),
							},
							"*",
						);
					}
				} catch (e) {
					/* ignore */
				}
				return response;
			})
			.catch(() => {
				/* network error, detail won't be captured */
			});

		return result;
	};

	// ─── XMLHttpRequest Interception ──────────────────────────

	var _open = XMLHttpRequest.prototype.open;
	var _send = XMLHttpRequest.prototype.send;
	var _setRequestHeader = XMLHttpRequest.prototype.setRequestHeader;

	XMLHttpRequest.prototype.open = function (method, url) {
		this.__ic_method = method ? method.toUpperCase() : "GET";
		this.__ic_url = url ? String(url) : "";
		this.__ic_reqId = nextReqId();
		this.__ic_reqHeaders = {};

		try {
			if (this.__ic_url) {
				window.postMessage(
					{
						_ic: "method",
						url: this.__ic_url,
						method: this.__ic_method,
						reqId: this.__ic_reqId,
					},
					"*",
				);
			}
		} catch (e) {
			/* ignore */
		}
		return _open.apply(this, arguments);
	};

	XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
		try {
			if (this.__ic_reqHeaders) {
				this.__ic_reqHeaders[name.toLowerCase()] = value;
			}
		} catch (e) {
			/* ignore */
		}
		return _setRequestHeader.apply(this, arguments);
	};

	XMLHttpRequest.prototype.send = function (body) {
		// Capture request body
		try {
			if (body != null) {
				if (typeof body === "string") {
					this.__ic_reqBody = truncateBody(body);
				} else if (body instanceof FormData) {
					var parts = [];
					body.forEach((val, key) => {
						if (typeof val === "string") {
							parts.push(key + "=" + val);
						} else {
							parts.push(key + "=[File: " + (val.name || "blob") + "]");
						}
					});
					this.__ic_reqBody = truncateBody(parts.join("&"));
				} else if (body instanceof ArrayBuffer || body instanceof Blob) {
					this.__ic_reqBody =
						"[Binary data: " + (body.size || body.byteLength || 0) + " bytes]";
				} else {
					this.__ic_reqBody = "[Body: " + typeof body + "]";
				}
			}
		} catch (e) {
			/* ignore */
		}

		// Listen for load to capture response
		this.addEventListener("loadend", () => {
			try {
				var responseHeaders = {};
				var allHeaders = this.getAllResponseHeaders();
				if (allHeaders) {
					allHeaders
						.trim()
						.split("\r\n")
						.forEach((line) => {
							var idx = line.indexOf(": ");
							if (idx > 0) {
								responseHeaders[line.substring(0, idx).toLowerCase()] =
									line.substring(idx + 2);
							}
						});
				}

				var contentType =
					responseHeaders["content-type"] ||
					this.getResponseHeader("content-type") ||
					"";
				var responseBody = null;

				if (
					isTextContentType(contentType) &&
					(this.responseType === "" || this.responseType === "text")
				) {
					responseBody = truncateBody(this.responseText);
				} else if (this.responseType === "json" && this.response != null) {
					try {
						responseBody = truncateBody(JSON.stringify(this.response));
					} catch (e) {
						/* ignore */
					}
				} else if (
					this.responseType === "blob" ||
					this.responseType === "arraybuffer"
				) {
					responseBody = "[Binary: " + contentType + "]";
				}

				window.postMessage(
					{
						_ic: "detail",
						reqId: this.__ic_reqId,
						url: this.__ic_url,
						method: this.__ic_method,
						status: this.status,
						statusText: this.statusText,
						requestHeaders: this.__ic_reqHeaders || {},
						requestBody: this.__ic_reqBody || null,
						responseHeaders: responseHeaders,
						responseBody: responseBody,
						responseType: contentType,
						timestamp: Date.now(),
					},
					"*",
				);
			} catch (e) {
				/* ignore */
			}
		});

		return _send.apply(this, arguments);
	};
})();
