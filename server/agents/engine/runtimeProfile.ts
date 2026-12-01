/**
 * 生成应用的单一运行时契约。
 * 工程模板、即时预览与 QA 类型解析必须从这里读取版本，禁止各自漂移。
 */
export const GENERATED_REACT_CDN_VERSION = "18.3.1";

export const GENERATED_PACKAGE_DEPENDENCIES: Record<string, string> = {
  react: "^18.3.1",
  "react-dom": "^18.3.1",
};

export const GENERATED_PACKAGE_DEV_DEPENDENCIES: Record<string, string> = {
  "@types/react": "^18.3.12",
  "@types/react-dom": "^18.3.1",
  "@vitejs/plugin-react": "^4.3.4",
  typescript: "^5.7.2",
  vite: "^5.4.11",
  tailwindcss: "^4.0.0",
  "@tailwindcss/vite": "^4.0.0",
};

/** 平台自身使用 React 19,内存工程 QA 必须显式解析到生成工程的 React 18 核心类型。 */
export const QA_TYPESCRIPT_PATHS: Record<string, string[]> = {
  react: ["node_modules/atoms-react-18-types"],
  "react/*": ["node_modules/atoms-react-18-types/*"],
};
