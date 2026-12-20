import { model, Schema } from "mongoose";

export const Content = model(
  "Content",
  new Schema({ _id: String, data: Schema.Types.Mixed }, { minimize: false }),
);