package com.clinicmanagement.controller;
import com.clinicmanagement.payment.PaymentSignatures;
import com.clinicmanagement.service.PaymentWebhookService;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
public class PaymentWebhookController {
    private final PaymentWebhookService webhook;
    public PaymentWebhookController(PaymentWebhookService webhook) {this.webhook=webhook;}
    @PostMapping(value="/api/v1/payment-webhooks/payos",consumes="application/json")
    public ResponseEntity<Void> receive(HttpServletRequest request) throws IOException {
        byte[] body=request.getInputStream().readNBytes(16385);
        if(body.length>16384) throw PaymentSignatures.invalid();
        webhook.receive(body);return ResponseEntity.ok().build();
    }
}
