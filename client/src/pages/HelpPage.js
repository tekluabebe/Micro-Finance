import React, { useCallback, useEffect, useState } from "react";
import API from "../services/api";
import { useAppContext } from "./context";
import { translate } from "../utils/translations";
import {
  FaBullhorn,
  FaBookOpen,
  FaCog,
  FaRegSmile,
  FaShieldAlt,
  FaHeadset,
  FaClock,
  FaSearch,
  FaKeyboard,
  FaQuestionCircle,
  FaInfoCircle,
  FaPaperPlane,
  FaTimes,
} from "react-icons/fa";

export default function HelpPage({ isSidebarOpen = true }) {
  const { language, darkMode } = useAppContext();
  const t = useCallback((text) => translate(language, text), [language]);
  const [isMobile, setIsMobile] = useState(window.innerWidth <= 768);
  const [searchTerm, setSearchTerm] = useState("");
  const [showSupportModal, setShowSupportModal] = useState(false);
  const [employees, setEmployees] = useState([]);
  const [recipientEmployeeId, setRecipientEmployeeId] = useState("");
  const [supportQuestion, setSupportQuestion] = useState("");
  const [responseDrafts, setResponseDrafts] = useState({});
  const [assignedRequests, setAssignedRequests] = useState([]);
  const [ownRequests, setOwnRequests] = useState([]);
  const [assignedFilter, setAssignedFilter] = useState("all");
  const [ownFilter, setOwnFilter] = useState("all");
  const [assignedExpanded, setAssignedExpanded] = useState(false);
  const [ownExpanded, setOwnExpanded] = useState(false);
  const [supportError, setSupportError] = useState("");
  const [supportStatus, setSupportStatus] = useState("");
  const [sendingRequest, setSendingRequest] = useState(false);
  const selectedEmployee = employees.find((employee) => employee._id === recipientEmployeeId);

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth <= 768);

    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

const loadEmployeeSupport = useCallback(async () => {
  const [employeeResult, inboxResult, sentResult] = await Promise.all([
    API.get("/help/employees"),
    API.get("/help/requests/inbox"),
    API.get("/help/requests/sent"),
  ]);
  setEmployees(employeeResult.data);
  setAssignedRequests(inboxResult.data);
  setOwnRequests(sentResult.data);
}, []);

useEffect(() => {
  let active = true;
  const load = () => {
    loadEmployeeSupport().catch((loadError) => {
      if (active) {
        setSupportError(t(loadError.response?.data?.message || "Unable to load support messages."));
      }
    });
  };
  load();
  const intervalId = window.setInterval(load, 30000);
  return () => {
    active = false;
    window.clearInterval(intervalId);
  };
}, [loadEmployeeSupport, t]);

const handleSendEmployeeSupportRequest = async (event) => {
  event.preventDefault();
  if (!recipientEmployeeId || !supportQuestion.trim()) {
    setSupportError(t("Select an employee and enter your question."));
    return;
  }

  setSendingRequest(true);
  setSupportError("");
  setSupportStatus("");
  try {
    await API.post("/help/requests", {
      recipientEmployeeId,
      question: supportQuestion.trim(),
    });
    setSupportQuestion("");
    setRecipientEmployeeId("");
    setShowSupportModal(false);
    setSupportStatus(t("Your support request was sent successfully."));
    loadEmployeeSupport().catch((loadError) => {
      setSupportError(t(loadError.response?.data?.message || "Unable to refresh support messages."));
    });
  } catch (sendError) {
    setSupportError(t(sendError.response?.data?.message || "Unable to send the support request."));
  } finally {
    setSendingRequest(false);
  }
};

const handleSendEmployeeSupportResponse = async (requestId) => {
  const response = responseDrafts[requestId]?.trim();
  if (!response) {
    setSupportError(t("Enter a response before sending."));
    return;
  }

  setSupportError("");
  setSupportStatus("");
  try {
    await API.post(`/help/requests/${requestId}/respond`, { response });
    setResponseDrafts((current) => ({ ...current, [requestId]: "" }));
    setSupportStatus(t("Response sent successfully."));
    loadEmployeeSupport().catch((loadError) => {
      setSupportError(t(loadError.response?.data?.message || "Unable to refresh support messages."));
    });
  } catch (responseError) {
    setSupportError(t(responseError.response?.data?.message || "Unable to send the support response."));
  }
};

const handleMarkAllNotificationsRead = async (box) => {
  setSupportError("");
  setSupportStatus("");
  try {
    await API.put("/help/requests/read-all", { box });
    await loadEmployeeSupport();
    setSupportStatus(t("Notifications marked as read."));
  } catch (readError) {
    setSupportError(t(readError.response?.data?.message || "Unable to mark notifications as read."));
  }
};

const isUnreadNotification = (request, box) =>
  box === "inbox"
    ? !request.recipientReadAt
    : request.status === "responded" && !request.senderReadAt;

const filterNotifications = (requests, box, filter) =>
  requests.filter((request) =>
    filter === "all" ||
    (filter === "unread" ? isUnreadNotification(request, box) : !isUnreadNotification(request, box))
  );

const visibleAssignedRequests = filterNotifications(assignedRequests, "inbox", assignedFilter);
const visibleOwnRequests = filterNotifications(ownRequests, "sent", ownFilter);

  const currentLeftMargin = isMobile
    ? "0px"
    : isSidebarOpen
    ? "100px"
    : "65px";

  const dynamicContainerStyle = {
    ...styles.container,
    backgroundColor: darkMode ? "#101827" : "#ffffff",
    color: darkMode ? "#f1f5f9" : "#202225",
    marginLeft: currentLeftMargin,
    width: isMobile ? "100%" : `calc(100% - ${currentLeftMargin})`,
  };

  const faqs = [
    {
      q: "Why is an overdue amount not showing?",
      a: "The loan has a two-month grace period, so overdue amounts do not appear until it ends.",
    },
    {
      q: "Can increasing my monthly savings help me qualify for a loan?",
      a: "Yes. The system allows a loan up to three times your current savings, so higher savings increase your borrowing limit.",
    },
    {
      q: "What should I do if I forget my password?",
      a: "Contact the system administrator and request a password reset.",
    },
    {
      q: "How can I download a report?",
      a: "Open Reports, select a month and year, then choose Download PDF.",
    },
  ];

  const helpMatches = (...terms) => {
    const query = searchTerm.trim().toLowerCase();
    return !query || terms.some((term) => t(term).toLowerCase().includes(query));
  };
  const showLoanGuide = helpMatches(
    "Loan Usage Guide",
    "Select an employee first to register a loan.",
    "Enter the share percentage correctly.",
    "Loan repayments begin in the third month; the first two months are a grace period.",
    "Late payments incur an automatic 50 ETB monthly penalty."
  );
  const showFaq = helpMatches("FAQ", ...faqs.flatMap((item) => [item.q, item.a]));
  const showSecurity = helpMatches(
    "Security Guide",
    "Always log out when you finish your work.",
    "Never share your password with anyone.",
    "Do not try to change system settings if you encounter a problem."
  );
  const showQuickActions = helpMatches(
    "Quick Actions",
    "Use these links to complete common tasks:",
    "View the main information",
    "Download report PDFs",
    "Adjust penalties"
  );
  const showSupport = helpMatches(
    "Technical Support",
    "Contact Technical Support",
    "System Status: Online"
  );
  const showHours = helpMatches("Support Hours", "Monday - Friday:", "Saturday:", "Sunday:");
  const hasResults = showLoanGuide || showFaq || showSecurity || showQuickActions || showSupport || showHours;
 
  return (
    <div className={`help-page-container ${darkMode ? "dark" : "light"}`} style={dynamicContainerStyle}>

      <section className="support-activity">
        {supportError && <p role="alert" className="support-message support-error">{supportError}</p>}
        {supportStatus && <p role="status" className="support-message support-success">{supportStatus}</p>}
        <div className="support-activity-grid">
          <div className="support-activity-card">
            <header className="notification-header">
              <button
                type="button"
                className="notification-toggle"
                aria-expanded={assignedExpanded}
                aria-controls="assigned-support-notifications"
                onClick={() => setAssignedExpanded((expanded) => !expanded)}
              >
                <span className="notification-toggle-title" role="heading" aria-level="2">{t("Requests assigned to you")}</span>
                {assignedRequests.some((request) => isUnreadNotification(request, "inbox")) && (
                  <span className="support-count">
                    {assignedRequests.filter((request) => isUnreadNotification(request, "inbox")).length}
                  </span>
                )}
                <span className="notification-toggle-icon" aria-hidden="true">{assignedExpanded ? "−" : "+"}</span>
              </button>
              <button
                type="button"
                className="notification-mark-all"
                disabled={!assignedRequests.some((request) => isUnreadNotification(request, "inbox"))}
                onClick={() => handleMarkAllNotificationsRead("inbox")}
              >
                {t("Mark all as read")}
              </button>
            </header>
            {assignedExpanded && <div id="assigned-support-notifications" className="notification-content">
            <div className="notification-filters" role="tablist" aria-label={t("Assigned request filters")}>
              {[
                { value: "all", label: "All" },
                { value: "read", label: "Read" },
                { value: "unread", label: "Unread" },
              ].map(({ value, label }) => (
                <button
                  type="button"
                  key={value}
                  role="tab"
                  aria-selected={assignedFilter === value}
                  className={assignedFilter === value ? "notification-filter active" : "notification-filter"}
                  onClick={() => setAssignedFilter(value)}
                >
                  {t(label)}
                </button>
              ))}
            </div>
            {visibleAssignedRequests.length === 0 ? (
              <p className="notification-empty">{t("No notifications")}</p>
            ) : visibleAssignedRequests.map((request) => {
              const sender = request.senderEmployeeId || {};
              const senderName = `${sender.firstName || ""} ${sender.lastName || ""}`.trim() || sender.memberId || t("Employee");
              const isUnread = isUnreadNotification(request, "inbox");
              return (
                <article className={`support-request-card ${isUnread ? "notification-unread" : "notification-read"}`} key={request._id}>
                  <p className="notification-sender">
                    <strong>{senderName}</strong> · {t(sender.role || "member")}
                    {isUnread && <span className="notification-unread-label">{t("Unread")}</span>}
                  </p>
                  <p>{request.question}</p>
                  {request.status === "pending" ? (
                    <>
                      <textarea
                        aria-label={t("Response")}
                        placeholder={t("Type your response here...")}
                        value={responseDrafts[request._id] || ""}
                        onChange={(event) => setResponseDrafts((current) => ({ ...current, [request._id]: event.target.value }))}
                      />
                      <button type="button" className="support-primary-btn" onClick={() => handleSendEmployeeSupportResponse(request._id)}>
                        {t("Send response")}
                      </button>
                    </>
                  ) : <p><strong>{t("Response:")}</strong> {request.response}</p>}
                </article>
              );
            })}
            </div>}
          </div>
          <div className="support-activity-card">
            <header className="notification-header">
              <button
                type="button"
                className="notification-toggle"
                aria-expanded={ownExpanded}
                aria-controls="your-support-notifications"
                onClick={() => setOwnExpanded((expanded) => !expanded)}
              >
                <span className="notification-toggle-title" role="heading" aria-level="2">{t("Your support requests")}</span>
                {ownRequests.some((request) => isUnreadNotification(request, "sent")) && (
                  <span className="support-count">
                    {ownRequests.filter((request) => isUnreadNotification(request, "sent")).length}
                  </span>
                )}
                <span className="notification-toggle-icon" aria-hidden="true">{ownExpanded ? "−" : "+"}</span>
              </button>
              <button
                type="button"
                className="notification-mark-all"
                disabled={!ownRequests.some((request) => isUnreadNotification(request, "sent"))}
                onClick={() => handleMarkAllNotificationsRead("sent")}
              >
                {t("Mark all as read")}
              </button>
            </header>
            {ownExpanded && <div id="your-support-notifications" className="notification-content">
            <div className="notification-filters" role="tablist" aria-label={t("Your request filters")}>
              {[
                { value: "all", label: "All" },
                { value: "read", label: "Read" },
                { value: "unread", label: "Unread" },
              ].map(({ value, label }) => (
                <button
                  type="button"
                  key={value}
                  role="tab"
                  aria-selected={ownFilter === value}
                  className={ownFilter === value ? "notification-filter active" : "notification-filter"}
                  onClick={() => setOwnFilter(value)}
                >
                  {t(label)}
                </button>
              ))}
            </div>
            {visibleOwnRequests.length === 0 ? (
              <p className="notification-empty">{t("No notifications")}</p>
            ) : visibleOwnRequests.map((request) => {
              const recipient = request.recipientEmployeeId || {};
              const recipientName = `${recipient.firstName || ""} ${recipient.lastName || ""}`.trim() || recipient.memberId || t("Employee");
              const isUnread = isUnreadNotification(request, "sent");
              return (
                <article className={`support-request-card ${isUnread ? "notification-unread" : "notification-read"}`} key={request._id}>
                  <p className="notification-sender">
                    <strong>{recipientName}</strong> · {t(recipient.role || "member")}
                    {isUnread && <span className="notification-unread-label">{t("Unread")}</span>}
                  </p>
                  <p>{request.question}</p>
                  <p className="support-request-status">{t(request.status)}</p>
                  {request.response && <p><strong>{t("Response:")}</strong> {request.response}</p>}
                </article>
              );
            })}
            </div>}
          </div>
        </div>
      </section>

      {/* HERO SECTION */}
      <section className="help-hero">
        <div className="hero-shape hero-shape-one" />
        <div className="hero-shape hero-shape-two" />
        <div className="hero-star star-one">✦</div>
        <div className="hero-star star-two">✦</div>

        <div className="hero-content">
          <div className="hero-logo">
            <FaRegSmile />
            <span>{t("Cooperative Help Center")}</span>
          </div>

          <h1>{t("Help Center")}</h1>

          <div className="search-box">
            <FaSearch />
            <input
              type="text"
              placeholder={t("Search")}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
        </div>
      </section>

      {/* INTRO SECTION */}
      <section className="help-intro">
        <h2>{t("Need help? We’ve got your back.")}</h2>
        <p>{t("Find answers about loans, savings, reports, passwords, and technical support here.")}</p>
      </section>

      {/* HELP CARDS */}
      <section className="help-cards-section">
        {!hasResults ? (
          <div className="no-results">
            {t("No help topics found for")} “{searchTerm}”.
          </div>
        ) : (
          <div className="help-grid">
            {/* LOAN GUIDE */}
            {showLoanGuide && (
              <div className="help-card">
                <div className="help-card-icon">
                  <FaBookOpen />
                </div>

                <h3>{t("Loan Usage Guide")}</h3>

                <ul className="card-list">
                  <li>{t("Select an employee first to register a loan.")}</li>
                  <li>{t("Enter the share percentage correctly.")}</li>
                  <li>{t("Loan repayments begin in the third month; the first two months are a grace period.")}</li>
                  <li>{t("Late payments incur an automatic 50 ETB monthly penalty.")}</li>
                </ul>
              </div>
            )}

            {/* FAQ */}
            {showFaq && (
              <div className="help-card faq-card">
                <div className="help-card-icon">
                  <FaInfoCircle />
                </div>

                <h3>{t("FAQ")}</h3>

                <div className="faq-scroll">
                  {faqs.map((item, index) => (
                    <div className="faq-item" key={index}>
                      <strong>{t("Question:")}</strong> {t(item.q)}
                      <br />
                      <span>
                        <strong>{t("Answer:")}</strong> {t(item.a)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* SECURITY */}
            {showSecurity && (
              <div className="help-card">
                <div className="help-card-icon">
                  <FaShieldAlt />
                </div>

                <h3>{t("Security Guide")}</h3>

                <ul className="card-list">
                  <li>{t("Always log out when you finish your work.")}</li>
                  <li>{t("Never share your password with anyone.")}</li>
                  <li>{t("Do not try to change system settings if you encounter a problem.")}</li>
                </ul>
              </div>
            )}

            {/* QUICK ACTIONS */}
            {showQuickActions && (
              <div className="help-card">
                <div className="help-card-icon">
                  <FaKeyboard />
                </div>

                <h3>{t("Quick Actions")}</h3>

                <p className="card-description">
                  {t("Use these links to complete common tasks:")}
                </p>

                <ul className="card-list">
                  <li>
                    <strong>{t("Dashboard")}:</strong> {t("View the main information")}
                  </li>
                  <li>
                    <strong>{t("Reports")}:</strong> {t("Download report PDFs")}
                  </li>
                  <li>
                    <strong>{t("Settings")}:</strong> {t("Adjust penalties")}
                  </li>
                </ul>
              </div>
            )}

            {/* TECHNICAL SUPPORT */}
            {showSupport && (
              <div className="help-card">
                <div className="help-card-icon">
                  <FaHeadset />
                </div>

                <h3>{t("Technical Support")}</h3>

                <div className="support-contact">
                  <p>
                    <strong>{t("Admin")}:</strong> Teklu Abebe Temitme
                  </p>

                  <p>
                    <strong>{t("Email:")}</strong>{" "}
                    <button
  type="button"
  className="support-contact-link"
  onClick={() => setShowSupportModal(true)}
>
  {t("Contact Technical Support")}
</button>
                  </p>

                  <p>
                    <strong>{t("Phone") }:</strong>{" "}
                    <a href="tel:+251905698140">+251905698140</a>
                  </p>
                </div>

                <div className="status-badge">{t("System Status: Online")}</div>
              </div>
            )}

            {/* SUPPORT HOURS */}
            {showHours && (
              <div className="help-card">
                <div className="help-card-icon">
                  <FaClock />
                </div>

                <h3>{t("Support Hours")}</h3>

                <ul className="card-list">
                  <li>
                    <strong>{t("Monday - Friday:")}</strong> 2:00 - 11:00
                  </li>
                  <li>
                    <strong>{t("Saturday:")}</strong> 2:00 - 6:00
                  </li>
                  <li>
                    <strong>{t("Sunday:")}</strong> {t("Closed")}
                  </li>
                </ul>
              </div>
            )}
            {showSupportModal && (
  <div className="support-modal-overlay">
    <div className="support-modal">
      <button
        className="support-modal-close"
        onClick={() => setShowSupportModal(false)}
      >
        <FaTimes />
      </button>

      <h2>{t("Contact Technical Support")}</h2>
      <p className="support-modal-description">
        {t("Choose an employee. Their role will be filled in automatically.")}
      </p>
      <form onSubmit={handleSendEmployeeSupportRequest}>
        <label htmlFor="support-recipient">{t("Select employee")}</label>
        <select
          id="support-recipient"
          value={recipientEmployeeId}
          onChange={(event) => setRecipientEmployeeId(event.target.value)}
          required
        >
          <option value="" disabled>{t("Select employee")}</option>
          {employees.map((employee) => {
            const name = `${employee.firstName || ""} ${employee.lastName || ""}`.trim();
            return (
              <option key={employee._id} value={employee._id}>
                {name || employee.memberId} ({employee.memberId})
              </option>
            );
          })}
        </select>

        <label htmlFor="support-role">{t("Role")}</label>
        <input id="support-role" value={selectedEmployee?.role ? t(selectedEmployee.role) : ""} readOnly />

        <label htmlFor="support-question">{t("Your question")}</label>
        <textarea
          id="support-question"
          placeholder={t("Describe your question or problem...")}
          value={supportQuestion}
          onChange={(event) => setSupportQuestion(event.target.value)}
          rows="6"
          required
        />
        {supportError && <p role="alert" className="support-error">{supportError}</p>}
        <button type="submit" className="support-primary-btn" disabled={sendingRequest}>
          <FaPaperPlane />
          {sendingRequest ? t("Sending...") : t("Send Request")}
        </button>
      </form>
    </div>
  </div>
)}
          </div>
        )}
      </section>

      <style>{`
        * {
          box-sizing: border-box;
        }
// Add to your styles object in HelpPage.js
        .support-contact-link {
  border: 0;
  padding: 0;
  background: transparent;
  color: #5865f2;
  cursor: pointer;
  font-weight: 700;
  text-decoration: underline;
}

.support-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(10, 15, 45, 0.72);
}

.support-modal {
  position: relative;
  width: min(480px, 100%);
  max-height: 90vh;
  overflow-y: auto;
  padding: 30px;
  border-radius: 16px;
  background: #ffffff;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.3);
}

.support-modal h2 {
  margin-top: 0;
  color: #3f4be7;
}

.support-modal form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.support-modal label {
  color: #202a3b;
  font-weight: 700;
}

.support-modal input,
.support-modal select,
.support-modal textarea {
  width: 100%;
  padding: 12px;
  border: 1px solid #d9ddec;
  border-radius: 8px;
  outline: none;
  font: inherit;
  box-sizing: border-box;
}

.support-modal input:focus,
.support-modal select:focus,
.support-modal textarea:focus {
  border-color: #5865f2;
}

.support-activity {
  max-width: 1280px;
  margin: 0 auto;
  padding: 24px 30px 0;
}

.support-activity-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
}

.support-activity-card,
.support-request-card {
  border: 1px solid #edf0f7;
  border-radius: 12px;
  background: #fff;
  padding: 18px;
  box-shadow: 0 5px 16px rgba(30, 40, 90, 0.06);
}

.support-activity-card h2 {
  margin: 0;
  color: #243248;
  font-size: 15px;
}

.notification-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 2px 0 14px;
  border-bottom: 1px solid #e6e9ef;
}

.notification-toggle {
  display: flex;
  min-width: 0;
  flex: 1;
  align-items: center;
  gap: 11px;
  padding: 12px 14px;
  border: 1px solid #e2ecea;
  border-radius: 12px;
  background: linear-gradient(135deg, #f8fbff 0%, #eef7f4 100%);
  text-align: left;
  cursor: pointer;
  box-shadow: 0 3px 10px rgba(34, 74, 88, 0.06);
  transition: background 160ms ease, border-color 160ms ease, box-shadow 160ms ease, transform 160ms ease;
}

.notification-toggle:hover {
  border-color: #b7d9d2;
  background: linear-gradient(135deg, #f2f8ff 0%, #e4f3ef 100%);
  box-shadow: 0 7px 16px rgba(34, 74, 88, 0.12);
  transform: translateY(-1px);
}

.notification-toggle:focus-visible {
  outline: 3px solid rgba(63, 75, 231, 0.28);
  outline-offset: 2px;
}

.notification-toggle[aria-expanded="true"] {
  border-color: #a9d2ca;
  background: linear-gradient(135deg, #f4f8ff 0%, #e5f4ef 100%);
}

.notification-toggle-title {
  flex: 1;
  color: #243248;
  font-size: 15px;
  font-weight: 800;
  letter-spacing: 0.01em;
}

.notification-toggle-icon {
  display: inline-flex;
  width: 28px;
  height: 28px;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: #dcefeb;
  color: #176b5b;
  font-size: 20px;
  font-weight: 600;
  line-height: 1;
  transition: transform 160ms ease;
}

.notification-content {
  padding-top: 2px;
}

.notification-mark-all {
  padding: 0;
  border: 0;
  background: transparent;
  color: #334155;
  font: inherit;
  font-size: 13px;
  text-decoration: underline;
  cursor: pointer;
  white-space: nowrap;
}

.notification-mark-all:disabled {
  opacity: 0.5;
  cursor: default;
}

.notification-filters {
  display: flex;
  gap: 4px;
  padding: 12px 0;
}

.notification-filter {
  min-width: 62px;
  padding: 7px 14px;
  border: 0;
  border-radius: 9px;
  background: #e8f5f2;
  color: #263648;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.notification-filter.active {
  background: #cbe8e2;
  font-weight: 700;
}

.notification-empty {
  margin: 4px 0 0;
  padding: 8px 0;
  color: #344256;
  text-align: center;
  font-size: 13px;
}

.support-request-card + .support-request-card {
  margin-top: 12px;
}

.support-request-card p {
  overflow-wrap: anywhere;
}

.support-request-card.notification-unread {
  border-color: #c8e7e1;
  background: #f7fbfa;
}

.notification-sender {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.notification-unread-label {
  border-radius: 999px;
  padding: 3px 8px;
  background: #dcefeb;
  color: #176b5b;
  font-size: 11px;
  font-weight: 700;
}

.support-request-card textarea {
  display: block;
  width: 100%;
  min-height: 84px;
  margin: 10px 0;
  padding: 10px;
  border: 1px solid #d9ddec;
  border-radius: 8px;
  font: inherit;
}

.support-request-status {
  font-weight: 700;
  text-transform: capitalize;
}

.support-count {
  display: inline-flex;
  min-width: 24px;
  height: 22px;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  padding: 0 7px;
  background: #e11d48;
  color: #fff;
  font-size: 12px;
  font-weight: 800;
}

.support-message {
  margin: 0 0 14px;
  padding: 10px 12px;
  border-radius: 8px;
}

.support-error {
  color: #b91c1c;
  background: #fef2f2;
}

.support-success {
  color: #047857;
  background: #ecfdf5;
}

.support-primary-btn:disabled {
  cursor: wait;
  opacity: 0.65;
}

.support-modal-close {
  position: absolute;
  top: 14px;
  right: 14px;
  border: 0;
  background: transparent;
  color: #657089;
  cursor: pointer;
  font-size: 20px;
}

.support-primary-btn,
.google-support-btn,
.support-switch-btn {
  width: 100%;
  padding: 12px;
  border: 0;
  border-radius: 8px;
  cursor: pointer;
  font-weight: 700;
}

.support-primary-btn {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 8px;
  background: #5865f2;
  color: #ffffff;
}

.google-support-btn {
  margin-top: 12px;
  background: #ffffff;
  color: #333333;
  border: 1px solid #d9ddec;
}

.support-switch-btn {
  margin-top: 10px;
  background: transparent;
  color: #5865f2;
}

@media (max-width: 520px) {
  .support-modal {
    padding: 22px;
  }

  .support-activity {
    padding-right: 16px;
    padding-left: 16px;
  }

  .support-activity-grid {
    grid-template-columns: 1fr;
  }
}

        .help-page-container {
          font-family: Arial, sans-serif;
          background: #ffffff;
          min-height: 100vh;
          overflow-x: hidden;
          transition: margin-left 0.3s ease, width 0.3s ease;
        }

        .help-page-container.dark {
          color: #f1f5f9;
        }

        .help-page-container.dark .support-activity-card,
        .help-page-container.dark .support-request-card,
        .help-page-container.dark .help-card,
        .help-page-container.dark .faq-item,
        .help-page-container.dark .no-results,
        .help-page-container.dark .support-modal,
        .help-page-container.dark .search-box {
          background: #1e293b;
          border-color: #475569;
          color: #f1f5f9;
        }

        .help-page-container.dark :is(.support-activity-card h2, .notification-toggle-title, .notification-empty, .support-request-card p, .support-contact, .help-intro h2, .help-intro p, .help-card h3, .card-description, .card-list, .faq-item, .faq-item span, .support-modal label, .no-results) {
          color: #f1f5f9;
        }

        .help-page-container.dark .notification-header {
          border-color: #475569;
        }

        .help-page-container.dark .notification-toggle {
          border-color: #475569;
          background: linear-gradient(135deg, #273449 0%, #243b3b 100%);
        }

        .help-page-container.dark .notification-toggle:hover,
        .help-page-container.dark .notification-toggle[aria-expanded="true"] {
          border-color: #5b8c81;
          background: linear-gradient(135deg, #2d3b52 0%, #294844 100%);
        }

        .help-page-container.dark .notification-toggle-title,
        .help-page-container.dark .notification-mark-all,
        .help-page-container.dark .notification-filter,
        .help-page-container.dark .support-request-card,
        .help-page-container.dark .faq-item {
          color: #e2e8f0;
        }

        .help-page-container.dark .notification-filter {
          background: #334155;
        }

        .help-page-container.dark .notification-filter.active {
          background: #176b5b;
          color: #ffffff;
        }

        .help-page-container.dark .notification-unread-label {
          background: #28564e;
          color: #d1fae5;
        }

        .help-page-container.dark .support-request-card.notification-unread {
          background: #223b3b;
          border-color: #3d746b;
        }

        .help-page-container.dark .faq-item strong,
        .help-page-container.dark .support-modal h2 {
          color: #a5b4fc;
        }

        .help-page-container.dark .help-card-icon {
          background: #303b63;
          color: #c7d2fe;
        }

        .help-page-container.dark .support-modal input,
        .help-page-container.dark .support-modal select,
        .help-page-container.dark .support-modal textarea,
        .help-page-container.dark .support-request-card textarea {
          background: #273449;
          border-color: #526179;
          color: #f1f5f9;
        }

        .help-page-container.dark .search-box input {
          color: #f1f5f9;
        }

        .help-page-container.dark .search-box input::placeholder,
        .help-page-container.dark .support-modal input::placeholder,
        .help-page-container.dark .support-modal textarea::placeholder,
        .help-page-container.dark .support-request-card textarea::placeholder {
          color: #cbd5e1;
          opacity: 1;
        }

        .help-page-container.dark .status-badge {
          background: #234b36;
          color: #bbf7d0;
        }

        .help-hero {
          position: relative;
          min-height: 320px;
          overflow: hidden;
          background: linear-gradient(135deg, #5865f2 0%, #3f4be7 55%, #2f39c9 100%);
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 35px 20px;
        }

        .hero-content {
          position: relative;
          z-index: 2;
          width: min(700px, 100%);
          text-align: center;
        }

        .hero-logo {
          position: absolute;
          top: -10px;
          left: 0;
          display: flex;
          align-items: center;
          gap: 8px;
          color: #ffffff;
          font-size: 15px;
          font-weight: 700;
        }

        .hero-logo svg {
          font-size: 22px;
        }

        .help-hero h1 {
          color: #ffffff;
          font-size: clamp(34px, 5vw, 54px);
          margin: 35px 0 28px;
          font-weight: 800;
        }

        .search-box {
          background: #ffffff;
          height: 58px;
          border-radius: 8px;
          display: flex;
          align-items: center;
          gap: 14px;
          padding: 0 20px;
          box-shadow: 0 10px 24px rgba(20, 30, 120, 0.22);
        }

        .search-box svg {
          color: #8d96aa;
          font-size: 19px;
        }

        .search-box input {
          border: none;
          outline: none;
          width: 100%;
          font-size: 16px;
          color: #202225;
          background: transparent;
        }

        .hero-shape {
          position: absolute;
          opacity: 0.16;
          border-radius: 50%;
          background: #d9ddff;
        }

        .hero-shape-one {
          width: 420px;
          height: 420px;
          left: -120px;
          bottom: -290px;
        }

        .hero-shape-two {
          width: 500px;
          height: 500px;
          right: -170px;
          bottom: -350px;
        }

        .hero-star {
          position: absolute;
          color: #a8e6ff;
          font-size: 34px;
        }

        .star-one {
          top: 55px;
          left: 20%;
        }

        .star-two {
          top: 70px;
          right: 20%;
        }

        .help-intro {
          text-align: center;
          max-width: 780px;
          margin: 0 auto;
          padding: 48px 20px 34px;
        }

        .help-intro h2 {
          margin: 0 0 14px;
          color: #2f3545;
          font-size: clamp(25px, 3vw, 34px);
          font-weight: 800;
        }

        .help-intro p {
          margin: 0;
          color: #5c6478;
          line-height: 1.8;
          font-size: 15px;
        }

        .help-cards-section {
          max-width: 1280px;
          margin: 0 auto;
          padding: 0 30px 55px;
        }

        .help-grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 24px;
        }

        .help-card {
          min-height: 285px;
          background: #ffffff;
          border: 1px solid #edf0f7;
          border-radius: 12px;
          padding: 26px 22px;
          box-shadow: 0 5px 16px rgba(30, 40, 90, 0.08);
          transition: transform 0.25s ease, box-shadow 0.25s ease;
          display: flex;
          flex-direction: column;
        }

        .help-card:hover {
          transform: translateY(-7px);
          box-shadow: 0 14px 28px rgba(63, 75, 231, 0.18);
        }

        .help-card-icon {
          width: 54px;
          height: 54px;
          margin-bottom: 15px;
          display: flex;
          align-items: center;
          justify-content: center;
          border-radius: 14px;
          background: #eef0ff;
          color: #5865f2;
          font-size: 26px;
        }

        .help-card h3 {
          margin: 0 0 15px;
          color: #4a56e8;
          font-size: 18px;
          font-weight: 800;
        }

        .card-description {
          margin: 0 0 12px;
          color: #5d6577;
          font-size: 14px;
        }

        .card-list {
          margin: 0;
          padding-left: 20px;
          color: #4f5668;
          font-size: 14px;
          line-height: 1.9;
        }

        .faq-card {
          min-height: 285px;
        }

        .faq-scroll {
          overflow-y: auto;
          max-height: 195px;
          padding-right: 5px;
        }

        .faq-item {
          background: #f3f4ff;
          border-left: 4px solid #5865f2;
          border-radius: 10px;
          padding: 11px 12px;
          margin-bottom: 10px;
          color: #4f5668;
          font-size: 13px;
          line-height: 1.65;
        }

        .faq-item span {
          color: #5d6577;
        }

        .faq-item strong {
          color: #3f4be7;
        }

        .support-contact {
          color: #4f5668;
          font-size: 14px;
          line-height: 1.7;
        }

        .support-contact p {
          margin: 4px 0;
        }

        .support-contact a {
          color: #5865f2;
          font-weight: 700;
          text-decoration: underline;
          word-break: break-word;
        }

        .status-badge {
          margin-top: auto;
          align-self: flex-start;
          padding: 7px 14px;
          border-radius: 20px;
          background: #e7f6e9;
          color: #2e7d32;
          font-size: 12px;
          font-weight: 800;
        }

        .no-results {
          text-align: center;
          padding: 45px 20px;
          color: #687087;
          font-size: 16px;
          background: #f7f8ff;
          border-radius: 10px;
        }

        @media (max-width: 1024px) {
          .help-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
        }

        @media (max-width: 768px) {
          .help-page-container {
            margin-left: 0 !important;
            width: 100% !important;
          }

          .help-hero {
            min-height: 290px;
            padding: 25px 18px;
          }

          .hero-logo {
            position: static;
            justify-content: center;
            margin-bottom: 20px;
          }

          .help-hero h1 {
            margin: 0 0 24px;
          }

          .help-cards-section {
            padding: 0 16px 40px;
          }

          .help-intro {
            padding: 35px 18px 28px;
          }
        }

        @media (max-width: 520px) {
          .help-grid {
            grid-template-columns: 1fr;
            gap: 16px;
          }

          .help-card {
            min-height: auto;
          }

          .search-box {
            height: 52px;
            padding: 0 15px;
          }

          .search-box input {
            font-size: 14px;
          }
        }
      `}</style>
    </div>
  );
}

const styles = {
  container: {
    backgroundColor: "#ffffff",
    minHeight: "100vh",
    padding: 0,
    boxSizing: "border-box",
  },
  notificationBadge: {
    position: "fixed",
    top: "80px",
    right: "20px",
    zIndex: 999,
  },
  supportButton: {
    padding: "10px 16px",
    background: "#4f46e5",
    color: "#fff",
    border: "none",
    borderRadius: "8px",
    cursor: "pointer",
    fontWeight: "600",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    position: "relative",
    boxShadow: "0 4px 12px rgba(79, 70, 229, 0.3)",
  },

  badge: {
    position: "absolute",
    top: "-8px",
    right: "-8px",
    background: "#ef4444",
    color: "#fff",
    borderRadius: "50%",
    width: "24px",
    height: "24px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: "12px",
    fontWeight: "700",
  },
   requestsPanel: {
    position: "absolute",
    top: "45px",
    right: "0",
    width: "450px",
    maxWidth: "90vw",
    maxHeight: "600px",
    overflowY: "auto",
    background: "#fff",
    border: "1px solid #e5e7eb",
    borderRadius: "12px",
    boxShadow: "0 10px 30px rgba(0, 0, 0, 0.15)",
    padding: "16px",
  },
  responsesPanel: {
    position: "absolute",
    top: "45px",
    right: "0",
    width: "450px",
    maxWidth: "90vw",
    maxHeight: "600px",
    overflowY: "auto",
    background: "#fff",
    border: "1px solid #e5e7eb",
    borderRadius: "12px",
    boxShadow: "0 10px 30px rgba(0, 0, 0, 0.15)",
    padding: "16px",
  },
   panelTitle: {
    margin: "0 0 16px 0",
    color: "#1f2937",
    fontSize: "16px",
    fontWeight: "700",
  },
  emptyMessage: {
    textAlign: "center",
    color: "#9ca3af",
    padding: "20px",
  },
  requestCard: {
    padding: "12px",
    border: "1px solid #e5e7eb",
    borderRadius: "8px",
    marginBottom: "12px",
    background: "#f9fafb",
  },
  requestHeader: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: "8px",
  },
  timestamp: {
    fontSize: "12px",
    color: "#9ca3af",
  },
  requestEmail: {
    margin: "6px 0",
    fontSize: "13px",
    color: "#374151",
  },
   requestQuestion: {
    margin: "8px 0",
    fontSize: "13px",
    color: "#1f2937",
    fontStyle: "italic",
    padding: "8px",
    background: "#fff",
    borderRadius: "4px",
    borderLeft: "3px solid #4f46e5",
  },
  responseForm: {
    marginTop: "12px",
  },
   responseTextarea: {
    width: "100%",
    padding: "8px",
    border: "1px solid #d1d5db",
    borderRadius: "6px",
    fontFamily: "inherit",
    fontSize: "13px",
    minHeight: "80px",
    resize: "vertical",
  },
   responseActions: {
    display: "flex",
    gap: "8px",
    marginTop: "8px",
  },
  sendBtn: {
    flex: 1,
    padding: "6px 12px",
    background: "#10b981",
    color: "#fff",
    border: "none",
    borderRadius: "6px",
    cursor: "pointer",
    fontWeight: "600",
    fontSize: "12px",
  },
   cancelBtn: {
    flex: 1,
    padding: "6px 12px",
    background: "#ef4444",
    color: "#fff",
    border: "none",
    borderRadius: "6px",
    cursor: "pointer",
    fontWeight: "600",
    fontSize: "12px",
  },
  replyBtn: {
    width: "100%",
    padding: "8px 12px",
    background: "#4f46e5",
    color: "#fff",
    border: "none",
    borderRadius: "6px",
    cursor: "pointer",
    fontWeight: "600",
    fontSize: "12px",
    marginTop: "8px",
  },
  responseCard: {
    padding: "12px",
    border: "1px solid #d1fae5",
    borderRadius: "8px",
    marginBottom: "12px",
    background: "#f0fdf4",
  },
  responseHeader: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: "8px",
  },
  originalQuestion: {
    margin: "8px 0",
    fontSize: "13px",
    color: "#374151",
    padding: "6px",
    background: "#fff",
    borderRadius: "4px",
  },
  responseMessage: {
    margin: "8px 0",
    fontSize: "13px",
    color: "#1f2937",
    padding: "8px",
    background: "#fff",
    borderRadius: "4px",
    borderLeft: "3px solid #10b981",
  },
  markReadBtn: {
    width: "100%",
    padding: "6px 12px",
    background: "#10b981",
    color: "#fff",
    border: "none",
    borderRadius: "6px",
    cursor: "pointer",
    fontWeight: "600",
    fontSize: "12px",
    marginTop: "8px",
  },
};