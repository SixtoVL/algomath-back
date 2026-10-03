import app from "./app.js";
import { createServer } from "http";

const server = createServer(app);

server.listen(3000, () => {
  console.log("Servidor corriendo en puerto 3000");
});
