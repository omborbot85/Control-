import { Component } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import App from "./App.jsx";

class Boundary extends Component {
  state = { err: null };
  static getDerivedStateFromError(err) { return { err }; }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div style={{ padding: 24, font: "700 16px system-ui" }}>
        <p>⚠ Ilovada xatolik: {String(this.state.err.message || this.state.err)}</p>
        <button className="btn" onClick={() => location.reload()}>Qayta yuklash</button>
      </div>
    );
  }
}
createRoot(document.getElementById("root")).render(<Boundary><App /></Boundary>);
