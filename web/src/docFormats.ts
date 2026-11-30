export type NewDocFormat =
  | "md"
  | "xlsx"
  | "docx"
  | "csv"
  | "yaml"
  | "json"
  | "jsonl"
  | "xml"
  | "sql"
  | "txt";

export interface DocFormatSpec {
  id: NewDocFormat;
  ext: string;
  heroLabel: string;
  title: string;
  shortDesc: string;
  iconKey: "md" | "sheet" | "doc" | "codeFile";
}

export const DEFAULT_NEW_FORMAT: NewDocFormat = "md";

export const DOC_FORMATS: readonly DocFormatSpec[] = [
  {
    id: "md",
    ext: ".md",
    heroLabel: "MARKDOWN",
    title: "Markdown",
    shortDesc: "实时预览写作",
    iconKey: "md",
  },
  {
    id: "xlsx",
    ext: ".xlsx",
    heroLabel: "EXCEL",
    title: "Excel 表格",
    shortDesc: "电子表格与公式",
    iconKey: "sheet",
  },
  {
    id: "docx",
    ext: ".docx",
    heroLabel: "DOCX",
    title: "Word 文档",
    shortDesc: "富文本排版文档",
    iconKey: "doc",
  },
  {
    id: "csv",
    ext: ".csv",
    heroLabel: "CSV",
    title: "CSV 表格",
    shortDesc: "轻量纯文本数据表",
    iconKey: "sheet",
  },
  {
    id: "yaml",
    ext: ".yaml",
    heroLabel: "YAML",
    title: "YAML 配置",
    shortDesc: "结构化配置文件",
    iconKey: "codeFile",
  },
  {
    id: "json",
    ext: ".json",
    heroLabel: "JSON",
    title: "JSON 数据",
    shortDesc: "校验与格式化",
    iconKey: "codeFile",
  },
  {
    id: "jsonl",
    ext: ".jsonl",
    heroLabel: "JSONL",
    title: "JSONL 日志",
    shortDesc: "逐行 JSON 记录",
    iconKey: "codeFile",
  },
  {
    id: "xml",
    ext: ".xml",
    heroLabel: "XML",
    title: "XML 文档",
    shortDesc: "标签树结构文档",
    iconKey: "codeFile",
  },
  {
    id: "sql",
    ext: ".sql",
    heroLabel: "SQL",
    title: "SQL 脚本",
    shortDesc: "查询与建表语句",
    iconKey: "codeFile",
  },
  {
    id: "txt",
    ext: ".txt",
    heroLabel: "TXT",
    title: "纯文本",
    shortDesc: "通用文本记事",
    iconKey: "codeFile",
  },
];

export const HERO_FORMAT_ORDER: readonly NewDocFormat[] = [
  "xlsx",
  "docx",
  "md",
  "csv",
  "yaml",
  "json",
  "jsonl",
  "xml",
  "sql",
  "txt",
];

export function getDocFormat(id: NewDocFormat): DocFormatSpec {
  return DOC_FORMATS.find((spec) => spec.id === id) ?? DOC_FORMATS[0]!;
}
